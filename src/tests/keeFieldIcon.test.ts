// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { KeeFieldIcon } from "../page/keeFieldIcon";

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
            anchor: expect.objectContaining({ screenX: 800, screenY: 400, screen: expect.any(Object) })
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
