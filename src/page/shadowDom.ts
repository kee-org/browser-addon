/*
  Helpers for finding form controls inside open shadow roots, and for crossing shadow boundaries
  when walking up the tree. Web components (Salesforce Lightning, Lit, Shoelace and many bank or SSO
  login pages) build their forms inside open shadow roots, which document.forms, getElementsByTagName
  and form.elements do not reach.

  Closed shadow roots are deliberately not pierced. A page that uses one has chosen to keep its DOM
  out of reach of other scripts, and there is no API to get at it from a content script anyway.
*/

// Upper bound for one walk of a DOM tree. Pages can be huge, and a scan runs in the page's main thread.
export const SHADOW_WALK_BUDGET_MS = 5000;

// The clock is read this often (in elements), not on every element, to keep the walk fast.
const CLOCK_CHECK_INTERVAL = 256;

export interface ShadowWalkOptions {
    budgetMs?: number;
    // Injectable clock so the budget can be tested without waiting. Defaults to performance.now.
    now?: () => number;
}

export interface ShadowRootScan {
    roots: ShadowRoot[];
    // True when the budget ran out, so roots may be incomplete.
    truncated: boolean;
}

export type ShadowFormControl = HTMLInputElement | HTMLSelectElement;

/*
  All open shadow roots under root, including roots nested in other shadow roots and root's own
  shadow root when root is a shadow host. The walk is depth-first over the light tree of each root.
*/
export function findOpenShadowRoots(root: Node, options: ShadowWalkOptions = {}): ShadowRootScan {
    const budgetMs = options.budgetMs ?? SHADOW_WALK_BUDGET_MS;
    const now = options.now ?? (() => performance.now());
    const deadline = now() + budgetMs;

    const roots: ShadowRoot[] = [];
    const pendingScopes: Node[] = [root];
    const ownRoot = (root as Element).shadowRoot;
    if (ownRoot) {
        roots.push(ownRoot);
        pendingScopes.push(ownRoot);
    }

    let visited = 0;
    while (pendingScopes.length > 0) {
        const scope = pendingScopes.pop();
        const walker = (scope.ownerDocument ?? (scope as Document)).createTreeWalker(
            scope,
            NodeFilter.SHOW_ELEMENT
        );
        for (let el = walker.nextNode() as Element; el; el = walker.nextNode() as Element) {
            if (++visited % CLOCK_CHECK_INTERVAL === 0 && now() > deadline) {
                return { roots, truncated: true };
            }
            const shadow = el.shadowRoot;
            if (shadow) {
                roots.push(shadow);
                pendingScopes.push(shadow);
            }
        }
    }
    return { roots, truncated: false };
}

// The <input> and <select> elements that live in the given shadow roots. Nested roots are listed
// separately by findOpenShadowRoots, so each control is returned once.
export function controlsInShadowRoots(roots: ShadowRoot[]): ShadowFormControl[] {
    const controls: ShadowFormControl[] = [];
    for (const root of roots) {
        root.querySelectorAll<ShadowFormControl>("input, select").forEach(c => controls.push(c));
    }
    return controls;
}

// The <input> and <select> elements inside open shadow roots under root.
export function findInputsInOpenShadowRoots(
    root: Node,
    options: ShadowWalkOptions = {}
): { inputs: ShadowFormControl[]; truncated: boolean } {
    const scan = findOpenShadowRoots(root, options);
    return { inputs: controlsInShadowRoots(scan.roots), truncated: scan.truncated };
}

// The element that a shadow-hosted node sits under in the light DOM: the outermost shadow host,
// walking up through nested hosts. A node in the light DOM is its own light-DOM element.
export function outermostLightElement(node: Node): Element {
    let current = node as Element;
    for (;;) {
        const root = current.getRootNode();
        if (!(root instanceof ShadowRoot)) return current;
        current = root.host;
    }
}

/*
  True when the element is in a shadow root whose outermost host is inside a light-DOM <form>.
  Such controls belong to that real form (its elements do not include them). Other shadow controls
  are grouped with the orphaned fields.
*/
export function isHostedInForm(element: Element): boolean {
    if (!(element.getRootNode() instanceof ShadowRoot)) return false;
    return outermostLightElement(element).closest("form") !== null;
}

// The parent of an element, crossing a shadow boundary to the shadow host. Element.parentElement
// stops at a shadow root's top element, which would hide the ancestors outside the shadow root.
export function parentElementAcrossShadow(node: Node): Element | null {
    if (node.parentElement) return node.parentElement;
    const parent = node.parentNode;
    return parent instanceof ShadowRoot ? parent.host : null;
}

// True when a is b or one of its ancestors, counting shadow hosts as ancestors of their shadow trees.
// Node.contains does not cross shadow boundaries.
export function isComposedAncestor(a: Node, b: Node): boolean {
    for (let node: Node | null = b; node; node = parentElementAcrossShadow(node)) {
        if (node === a) return true;
    }
    return false;
}

// The focused element of a document, looking inside open shadow roots. document.activeElement is
// the shadow host for a focused control inside a shadow root.
export function deepActiveElement(doc: Document): Element | null {
    let active = doc.activeElement;
    while (active?.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
    }
    return active;
}
