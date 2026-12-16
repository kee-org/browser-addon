// The floating popup: Kee's normal popup page shown in a small extension-owned window next to the
// field the user clicked. It is used where the toolbar popup cannot be opened: in windows that have
// no toolbar (for example a sign-in window opened by window.open() with features), in Chromium
// 123-126 which cannot open the toolbar popup from code, when chrome.action.openPopup still fails
// after a retry, and always when the user has asked for it (alwaysOpenFloatingPopup).
// The popup page is not injected into the web page, so the page cannot read or influence it.
// No kee import here, and the browser APIs are passed in, so the logic can be tested on its own.

// The popup page body is fixed at 400 x 570 CSS px (src/popup/index.html). The window frame
// (title bar, borders and, in Firefox, a read-only URL bar) is added to that. These are estimates
// with some margin, to be tuned by trying them on each platform.
export const FLOATING_POPUP_WIDTH = 420;
export const FLOATING_POPUP_HEIGHT = 650;
// The matched entries need more room than the password generator does
export const FLOATING_POPUP_MATCHES_WIDTH = FLOATING_POPUP_WIDTH + 40;
// Gap between the clicked point and the top of the floating popup
const ANCHOR_GAP_Y = 16;
// Where the popup goes with no click position: near the top-right of the target window, about
// where the toolbar button would be.
const DEFAULT_MARGIN_X = 8;
const DEFAULT_TOP_OFFSET = 90;
// Screen coordinates beyond this are not believable
const MAX_COORDINATE = 100000;

export interface ScreenAnchor {
    screenX: number;
    screenY: number;
    // The available area of the screen the click was on (window.screen.availLeft etc.), so the
    // popup can sit outside a small sign-in window without going off the screen
    screen?: WindowBounds;
}

export interface WindowBounds {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface PopupPosition {
    left: number;
    top: number;
}

export interface FloatingPopupDecisionInput {
    alwaysOpenFloatingPopup: boolean;
    // Undefined when the window could not be looked up
    targetWindowType: string | undefined;
    // Whether chrome.action.openPopup exists (it does not in Chromium 123-126)
    openPopupSupported: boolean;
}

// Whether to skip the toolbar popup and go straight to the floating popup. The toolbar popup may
// still turn out to fail later, which the caller handles separately.
export function shouldOpenFloatingPopupFirst(input: FloatingPopupDecisionInput): boolean {
    if (input.alwaysOpenFloatingPopup) return true;
    if (input.targetWindowType !== undefined && input.targetWindowType !== "normal") return true;
    if (!input.openPopupSupported) return true;
    return false;
}

// A window of this type shows a toolbar with the Kee button. An unknown type is assumed to.
export function windowHasToolbar(windowType: string | undefined): boolean {
    return windowType === undefined || windowType === "normal";
}

// Anchor values come from a page's message, so only believable numbers are used.
export function sanitiseAnchor(anchor: unknown): ScreenAnchor | undefined {
    const a = anchor as Partial<ScreenAnchor> | null | undefined;
    if (!a || typeof a !== "object") return undefined;
    const { screenX, screenY } = a;
    if (typeof screenX !== "number" || typeof screenY !== "number") return undefined;
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return undefined;
    if (Math.abs(screenX) > MAX_COORDINATE || Math.abs(screenY) > MAX_COORDINATE) return undefined;
    const screen = a.screen as Partial<WindowBounds> | undefined;
    if (validBounds(screen) && [screen.left, screen.top].every(v => Math.abs(v) <= MAX_COORDINATE)) {
        const { left, top, width, height } = screen;
        return { screenX, screenY, screen: { left, top, width, height } };
    }
    return { screenX, screenY };
}

function validBounds(b: Partial<WindowBounds> | undefined): b is WindowBounds {
    return (
        !!b &&
        [b.left, b.top, b.width, b.height].every(v => typeof v === "number" && Number.isFinite(v)) &&
        b.width > 0 &&
        b.height > 0
    );
}

function clamp(value: number, min: number, max: number): number {
    // A window smaller than the popup aligns the popup to its left/top
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
}

// Where to put the floating popup, in screen coordinates. With a click position the popup goes just
// below it (or above it, when there is no room below) with its right edge near the click (the Kee
// icon is at the right-hand edge of the field), kept on the click's screen when that is known, or
// else inside the target window. Without one it goes at the top-right of the target window.
// Returns undefined when there is nothing to base a position on, so the browser chooses.
// Note: on Wayland the compositor ignores requested window positions.
export function computeFloatingPopupPosition(
    anchor: ScreenAnchor | undefined,
    targetBounds: Partial<WindowBounds> | undefined,
    size: { width: number; height: number } = { width: FLOATING_POPUP_WIDTH, height: FLOATING_POPUP_HEIGHT }
): PopupPosition | undefined {
    const validAnchor = sanitiseAnchor(anchor);
    const bounds = validBounds(targetBounds) ? targetBounds : undefined;
    if (!validAnchor && !bounds) return undefined;

    let left: number;
    let top: number;
    let area: WindowBounds | undefined;
    if (validAnchor) {
        area = validAnchor.screen ?? bounds;
        left = validAnchor.screenX - size.width;
        top = validAnchor.screenY + ANCHOR_GAP_Y;
        if (area && top + size.height > area.top + area.height) {
            const above = validAnchor.screenY - ANCHOR_GAP_Y - size.height;
            if (above >= area.top) top = above;
        }
    } else {
        area = bounds;
        left = bounds.left + bounds.width - size.width - DEFAULT_MARGIN_X;
        top = bounds.top + DEFAULT_TOP_OFFSET;
    }
    if (area) {
        left = clamp(left, area.left, area.left + area.width - size.width);
        top = clamp(top, area.top, area.top + area.height - size.height);
    }
    return { left: Math.round(left), top: Math.round(top) };
}

export interface FloatingWindow {
    id?: number;
    left?: number;
    top?: number;
    width?: number;
    height?: number;
    type?: string;
    focused?: boolean;
    tabs?: { id?: number }[];
}

export interface FloatingPopupWindowsApi {
    create(info: {
        type: "popup";
        url: string;
        focused: boolean;
        width: number;
        height: number;
        left?: number;
        top?: number;
    }): Promise<FloatingWindow | undefined>;
    get(windowId: number): Promise<FloatingWindow>;
    remove(windowId: number): Promise<void>;
    update(windowId: number, info: { focused: boolean }): Promise<unknown>;
}

export interface FloatingPopupTabsApi {
    update(tabId: number, info: { active: boolean }): Promise<unknown>;
}

export interface FloatingPopupDeps {
    windows: FloatingPopupWindowsApi;
    tabs: FloatingPopupTabsApi;
    popupUrl: string;
    // chrome.windows.WINDOW_ID_NONE
    windowIdNone?: number;
    log?: (message: string) => void;
    // Injectable so that expiry and the opening guard can be tested without waiting
    now?: () => number;
}

// A launch token that no popup page has claimed within this time is useless (the window opens in
// well under a second), so it is refused rather than kept for ever.
export const FLOATING_POPUP_TOKEN_TTL_MS = 60000;
// The opening guard never lasts longer than this, whatever happens to windows.create
export const FLOATING_POPUP_OPENING_GUARD_MS = 2000;
// The query string parameter that carries the launch token
export const FLOATING_POPUP_TOKEN_PARAM = "floating";

// The token of a floating popup page, from the URL the browser reports for the connecting port.
// Null for the toolbar popup and for anything that is not Kee's popup page.
export function floatingTokenFromUrl(url: string | undefined, popupUrl: string): string | null {
    if (!url) return null;
    try {
        const u = new URL(url);
        const base = new URL(popupUrl);
        if (u.origin !== base.origin || u.pathname !== base.pathname) return null;
        const token = u.searchParams.get(FLOATING_POPUP_TOKEN_PARAM);
        return token ? token : null;
    } catch {
        return null;
    }
}

export interface FloatingPopupLaunch {
    tabId: number;
    windowId: number;
}

// Whether a window or tab event may change which tab is in the foreground while a floating popup is
// being opened (see FloatingPopupManager.shouldIgnoreWhileOpening): only the target's own window.
export function allowedWhileOpening(
    guard: { targetWindowId: number } | null,
    eventWindowId: number | undefined
): boolean {
    return !guard || eventWindowId === guard.targetWindowId;
}

export interface FloatingPopupState {
    windowId: number;
    pickerTabId: number | undefined;
    targetTabId: number;
    targetWindowId: number;
}

// Holds at most one floating popup. The browser event handlers (see main.ts) call the on* methods.
export class FloatingPopupManager {
    private current: (FloatingPopupState & { hadFocus: boolean }) | null = null;
    private readonly windowIdNone: number;
    private readonly log: (message: string) => void;
    private readonly now: () => number;
    // One-time launch tokens of popups that have not connected yet
    private readonly tokens = new Map<string, FloatingPopupLaunch & { createdAt: number }>();
    private opening: { targetWindowId: number; timer: ReturnType<typeof setTimeout> } | null = null;

    constructor(private readonly deps: FloatingPopupDeps) {
        this.windowIdNone = deps.windowIdNone ?? -1;
        this.log = deps.log ?? (() => undefined);
        this.now = deps.now ?? (() => Date.now());
    }

    // The launch a popup page's token stands for. The token works once: the first caller gets the
    // launch and a second one (or an expired or unknown token) gets null.
    claimToken(token: string | null | undefined): FloatingPopupLaunch | null {
        if (!token) return null;
        const launch = this.tokens.get(token);
        if (!launch) return null;
        this.tokens.delete(token);
        if (this.now() - launch.createdAt >= FLOATING_POPUP_TOKEN_TTL_MS) return null;
        return { tabId: launch.tabId, windowId: launch.windowId };
    }

    // The launch for the popup page that connected from this URL (the sender URL, set by the browser)
    claimFromSenderUrl(url: string | undefined): FloatingPopupLaunch | null {
        return this.claimToken(floatingTokenFromUrl(url, this.deps.popupUrl));
    }

    get pendingTokenCount(): number {
        return this.tokens.size;
    }

    // While a popup is being opened the browser can report focus and activation of its new window
    // before windows.create resolves. Foreground tracking ignores events for any other window than
    // the target's during that time. Always ends: when open() finishes, or after a short timeout.
    shouldIgnoreWhileOpening(eventWindowId: number | undefined): boolean {
        return !allowedWhileOpening(this.opening, eventWindowId);
    }

    get isOpening(): boolean {
        return this.opening !== null;
    }

    private beginOpening(targetWindowId: number) {
        this.endOpening();
        const timer = setTimeout(() => {
            if (this.opening?.timer === timer) this.opening = null;
        }, FLOATING_POPUP_OPENING_GUARD_MS);
        this.opening = { targetWindowId, timer };
        return timer;
    }

    private endOpening(timer?: ReturnType<typeof setTimeout>) {
        if (!this.opening || (timer !== undefined && this.opening.timer !== timer)) return;
        clearTimeout(this.opening.timer);
        this.opening = null;
    }

    get state(): Readonly<FloatingPopupState> | null {
        return this.current;
    }

    get targetTabId(): number | undefined {
        return this.current?.targetTabId;
    }

    isFloatingPopupWindow(windowId: number | undefined): boolean {
        return !!this.current && windowId === this.current.windowId;
    }

    isFloatingPopupTab(tabId: number | undefined): boolean {
        return !!this.current && this.current.pickerTabId !== undefined && tabId === this.current.pickerTabId;
    }

    // Closes any existing floating popup and opens a new one for the target tab. Returns false when
    // the browser could not create the window, so the caller can fall back to something else.
    async open(
        target: { tabId: number; windowId: number },
        anchor?: ScreenAnchor,
        width: number = FLOATING_POPUP_WIDTH
    ): Promise<boolean> {
        await this.close({ refocusTarget: false });
        this.tokens.clear();

        let bounds: FloatingWindow | undefined;
        try {
            bounds = await this.deps.windows.get(target.windowId);
        } catch (e) {
            this.log("Could not read the bounds of the target window: " + e);
        }
        const position = computeFloatingPopupPosition(anchor, bounds, { width, height: FLOATING_POPUP_HEIGHT });

        // The popup page proves it belongs to this launch with a one-time token in its URL. It is
        // recorded before the window exists because the page can connect before create() resolves.
        const token = crypto.randomUUID();
        this.tokens.set(token, { tabId: target.tabId, windowId: target.windowId, createdAt: this.now() });

        const guard = this.beginOpening(target.windowId);
        let created: FloatingWindow | undefined;
        try {
            created = await this.deps.windows.create({
                type: "popup",
                url: `${this.deps.popupUrl}?${FLOATING_POPUP_TOKEN_PARAM}=${token}`,
                focused: true,
                width,
                height: FLOATING_POPUP_HEIGHT,
                ...(position ?? {})
            });
        } catch (e) {
            this.log("Could not create the floating popup window: " + e);
            this.tokens.delete(token);
            return false;
        } finally {
            this.endOpening(guard);
        }
        if (!created || typeof created.id !== "number") {
            this.tokens.delete(token);
            return false;
        }

        this.current = {
            windowId: created.id,
            pickerTabId: created.tabs?.[0]?.id,
            targetTabId: target.tabId,
            targetWindowId: target.windowId,
            // The window was created focused, and its focus event may have arrived before this
            // point, when the window was not yet known
            hadFocus: created.focused !== false
        };
        return true;
    }

    // Closes the floating popup, if there is one. By default the target tab is brought back to the
    // front, as it would be when the user closes the popup themselves.
    async close(options: { refocusTarget: boolean } = { refocusTarget: true }): Promise<void> {
        // A popup that never connected leaves its token behind
        this.tokens.clear();
        const popup = this.current;
        if (!popup) return;
        // The window's removal event arrives later and must not refocus when it was not wanted
        this.current = null;
        try {
            await this.deps.windows.remove(popup.windowId);
        } catch {
            // Already closed by the user or the browser
        }
        if (options.refocusTarget) await this.refocus(popup);
    }

    private async refocus(popup: FloatingPopupState): Promise<void> {
        try {
            await this.deps.windows.update(popup.targetWindowId, { focused: true });
            await this.deps.tabs.update(popup.targetTabId, { active: true });
        } catch {
            // The tab or window may have gone away
        }
    }

    // chrome.windows.onRemoved
    async onWindowRemoved(windowId: number): Promise<void> {
        const popup = this.current;
        if (!popup || windowId !== popup.windowId) return;
        this.current = null;
        await this.refocus(popup);
    }

    // chrome.tabs.onRemoved
    async onTabRemoved(tabId: number): Promise<void> {
        if (this.current && tabId === this.current.targetTabId) {
            await this.close({ refocusTarget: false });
        }
    }

    // chrome.windows.onFocusChanged. Light dismiss, like the toolbar popup: the popup closes when
    // the user moves to another browser window, but only once it has had focus itself. Losing focus
    // to no window at all is ignored because some Linux window managers report that transiently.
    async onFocusChanged(windowId: number): Promise<void> {
        const popup = this.current;
        if (!popup || windowId === this.windowIdNone) return;
        if (windowId === popup.windowId) {
            popup.hadFocus = true;
            return;
        }
        if (popup.hadFocus) {
            this.log("Focus moved to another window so the floating popup is closing");
            // The user has chosen where to go, so do not take the focus back
            await this.close({ refocusTarget: false });
        }
    }
}
