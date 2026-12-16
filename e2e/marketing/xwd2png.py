# Converts an XWD screenshot (from xwd -root) to a PNG cropped to a rectangle.
# Usage: python3 -I xwd2png.py in.xwd out.png x y width height
import struct
import sys

from PIL import Image

HEADER_FIELDS = 25  # fixed XWD header: 25 CARD32 values before the window name


def main() -> None:
    src, dst = sys.argv[1], sys.argv[2]
    x, y, w, h = (int(v) for v in sys.argv[3:7])
    with open(src, "rb") as f:
        data = f.read()
    header_size = struct.unpack(">I", data[0:4])[0]
    endian = ">" if header_size < 4096 else "<"
    fields = struct.unpack(endian + "I" * HEADER_FIELDS, data[0:HEADER_FIELDS * 4])
    header_size = fields[0]
    bits_per_pixel = fields[11]
    bytes_per_line = fields[12]
    pixmap_width, pixmap_height = fields[4], fields[5]
    byte_order = fields[7]  # 0 = LSBFirst, 1 = MSBFirst
    ncolors = fields[19]
    if bits_per_pixel != 32:
        raise SystemExit(f"unsupported XWD depth: {bits_per_pixel} bits per pixel")
    offset = header_size + ncolors * 12
    pixels = data[offset:offset + bytes_per_line * pixmap_height]
    mode = "BGRX" if byte_order == 0 else "XRGB"
    full = Image.frombuffer("RGB", (pixmap_width, pixmap_height), pixels, "raw", mode, bytes_per_line, 1)
    full.crop((x, y, min(x + w, pixmap_width), min(y + h, pixmap_height))).save(dst, "PNG")


if __name__ == "__main__":
    main()
