import { execFileSync } from "child_process";
import { mkdirSync, rmSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { tmpdir } from "os";

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

const CONVERTER = join(dirname(fileURLToPath(import.meta.url)), "xwd2png.py");

// Captures a rectangle of the X screen (the whole root window, so the popup bubble is included) to a
// PNG. Needs xwd and python3 with Pillow. The rectangle is in physical pixels.
export function captureScreenRect(display: string, rect: Rect, outPng: string): void {
    const dir = join(tmpdir(), `kee-marketing-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    const xwd = join(dir, "root.xwd");
    try {
        execFileSync("xwd", ["-root", "-silent", "-display", display, "-out", xwd], { stdio: "pipe" });
        mkdirSync(dirname(outPng), { recursive: true });
        execFileSync(
            "python3",
            ["-I", CONVERTER, xwd, outPng, String(rect.x), String(rect.y), String(rect.width), String(rect.height)],
            { stdio: "pipe" }
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
