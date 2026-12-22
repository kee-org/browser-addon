// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { KeeFieldIcon } from "../page/keeFieldIcon";
import { configManager } from "../common/ConfigManager";

const ICON_RECT = { left: 0, top: 0, width: 200, height: 30, bottom: 30, right: 200 };

function setup() {
    const port = { postMessage: vi.fn() };
    const icon = new KeeFieldIcon(port as unknown as chrome.runtime.Port, {} as any);
    const input = document.createElement("input");
    input.getBoundingClientRect = () => ICON_RECT as DOMRect;
    return { port, icon, input };
}

describe("KeeFieldIcon click handling", () => {
    it("asks the background to show matches in the popup when the user clicks the icon", () => {
        const { port, icon, input } = setup();
        icon.handleEvent({ type: "click", isTrusted: true, target: input, clientX: 190, clientY: 15, screenX: 800, screenY: 400 } as unknown as Event);
        expect(port.postMessage).toHaveBeenCalledTimes(1);
        expect(port.postMessage).toHaveBeenCalledWith({
            action: "showMatchesInPopup",
            anchor: expect.objectContaining({ screenX: 800, screenY: 400, screen: expect.any(Object) }),
            webauthnField: false
        });
    });

    it("ignores a synthetic click on the icon", () => {
        const { port, icon, input } = setup();
        icon.handleEvent({ type: "click", isTrusted: false, target: input, clientX: 190, clientY: 15 } as unknown as Event);
        expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("ignores a trusted click outside the icon zone", () => {
        const { port, icon, input } = setup();
        icon.handleEvent({ type: "click", isTrusted: true, target: input, clientX: 50, clientY: 15 } as unknown as Event);
        expect(port.postMessage).not.toHaveBeenCalled();
    });

    it("ignores a script-dispatched click on an icon that is attached to the field", () => {
        const { port, icon, input } = setup();
        // Attach the listener the same way the page script does for a matched field.
        (icon as any).addIcon({ DOMelement: input, field: { type: "text" } }, "data:image/png;base64,");
        input.dispatchEvent(new MouseEvent("click", { clientX: 190, clientY: 15, bubbles: true }));
        expect(port.postMessage).not.toHaveBeenCalled();
    });
});

describe("F3: the sign-in offer's icon on webauthn fields", () => {
    function page(html: string) {
        document.body.innerHTML = html;
        for (const el of Array.from(document.querySelectorAll("input"))) {
            Object.defineProperty(el, "offsetWidth", { value: 200, configurable: true });
            (el as HTMLElement).getBoundingClientRect = () => ICON_RECT as DOMRect;
        }
        return Array.from(document.querySelectorAll("input")) as HTMLInputElement[];
    }

    function offerSetup(html: string) {
        const port = { postMessage: vi.fn() };
        const icon = new KeeFieldIcon(port as unknown as chrome.runtime.Port, {} as any);
        const inputs = page(html);
        return { port, icon, inputs };
    }

    const SIGN_IN = '<input id="user" autocomplete="username webauthn"><input id="other" autocomplete="username"><input id="pw" type="password" autocomplete="current-password">';

    it("F3: when the offer is on, only fields with the webauthn token get the icon and a tooltip", () => {
        const { icon, inputs } = offerSetup(SIGN_IN);
        icon.setSignInOffer(true);
        const [user, other, pw] = inputs;
        expect(user.style.getPropertyValue("background-image")).toContain("data:image/png");
        expect(user.getAttribute("title")).toBeTruthy();
        expect(other.style.getPropertyValue("background-image")).toBe("");
        expect(pw.style.getPropertyValue("background-image")).toBe("");
    });

    it("F3: when the offer is off, the offer's icons and tooltips are removed, and the page's own title comes back", () => {
        const { icon, inputs } = offerSetup('<input id="user" autocomplete="webauthn" title="Your name">');
        icon.setSignInOffer(true);
        expect(inputs[0].getAttribute("title")).not.toBe("Your name");
        icon.setSignInOffer(false);
        expect(inputs[0].style.getPropertyValue("background-image")).toBe("");
        expect(inputs[0].getAttribute("title")).toBe("Your name");
    });

    it("F3: the offer leaves a field alone when it already has a password icon, and ending the offer keeps that icon", () => {
        const { icon, inputs } = offerSetup('<input id="user" autocomplete="username webauthn">');
        const [user] = inputs;
        (icon as any).addIcon({ DOMelement: user, field: { type: "text" } }, "data:image/png;base64,PW");
        icon.setSignInOffer(true);
        icon.setSignInOffer(false);
        expect(user.style.getPropertyValue("background-image")).toContain("PW");
    });

    it("F3: with the field icons switched off in settings, the offer decorates nothing", () => {
        const before = configManager.current.showFieldIcons;
        configManager.current.showFieldIcons = false;
        try {
            const { icon, inputs } = offerSetup(SIGN_IN);
            icon.setSignInOffer(true);
            expect(inputs[0].style.getPropertyValue("background-image")).toBe("");
        } finally {
            configManager.current.showFieldIcons = before;
        }
    });

    it("F3: a trusted click on the offer's icon asks the background for the matches, as a password icon does", () => {
        const { port, icon, inputs } = offerSetup(SIGN_IN);
        icon.setSignInOffer(true);
        const user = inputs[0];
        user.dispatchEvent(new MouseEvent("click", { clientX: 190, clientY: 15, bubbles: true }));
        expect(port.postMessage).not.toHaveBeenCalled(); // a synthetic click does nothing
        icon.handleEvent({ type: "click", isTrusted: true, target: user, clientX: 190, clientY: 15 } as unknown as Event);
        expect(port.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ action: "showMatchesInPopup", webauthnField: true })
        );
    });

    it("F3: only a click on a webauthn field is marked as a passkey field click", () => {
        const { port, icon, input } = setup();
        input.setAttribute("autocomplete", "current-password");
        icon.handleEvent({ type: "click", isTrusted: true, target: input, clientX: 190, clientY: 15 } as unknown as Event);
        input.setAttribute("autocomplete", "Username WebAuthn");
        icon.handleEvent({ type: "click", isTrusted: true, target: input, clientX: 190, clientY: 15 } as unknown as Event);
        expect(port.postMessage.mock.calls.map(c => c[0].webauthnField)).toEqual([false, true]);
    });
});
