# -*- coding: utf-8 -*-
"""生成「票搭子」正式应用图标：方案 O · 活页环。
深蓝圆角底 + 白色票据 + 橙色活页环扣住左上角；扁平、无渐变、无文字。
16 / 24 / 32 px 任务栏小图标单独重绘简化（放大主体、减少细线），非大图硬缩。
输出：app/assets/icon.ico（7 尺寸）、docs/assets/icon-256.png、docs/assets/icon-64.png。
"""
import math
import os
import struct
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MASTER = 1024
SCALE = MASTER / 256.0

DEEP_BLUE = (24, 87, 200, 255)
ORANGE = (255, 138, 30, 255)
WHITE = (255, 255, 255, 255)


def rr(prims, x, y, w, h, r, fill):
    prims.append(("rr", (x, y, w, h, r, fill)))


def arc_band(prims, cx, cy, ro, ri, a0, a1, fill, steps=72):
    pts = []
    for i in range(steps + 1):
        a = math.radians(a0 + (a1 - a0) * i / steps)
        pts.append((cx + ro * math.cos(a), cy + ro * math.sin(a)))
    for i in range(steps, -1, -1):
        a = math.radians(a0 + (a1 - a0) * i / steps)
        pts.append((cx + ri * math.cos(a), cy + ri * math.sin(a)))
    prims.append(("poly", (pts, fill)))


def make_prims(small=False):
    p = []
    rr(p, 0, 0, 256, 256, 58, DEEP_BLUE)
    if small:
        rr(p, 48, 72, 160, 140, 14, WHITE)
        rr(p, 84, 152, 100, 20, 10, DEEP_BLUE)
        arc_band(p, 88, 80, 46, 22, 0, 360, ORANGE)
    else:
        rr(p, 56, 76, 152, 136, 14, WHITE)
        rr(p, 80, 144, 80, 12, 6, DEEP_BLUE)
        rr(p, 80, 172, 52, 12, 6, DEEP_BLUE)
        arc_band(p, 88, 84, 40, 20, 0, 360, ORANGE)
    return p


def render(prims, size):
    im = Image.new("RGBA", (MASTER, MASTER), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for kind, args in prims:
        if kind == "rr":
            x, y, w, h, r, fill = args
            d.rounded_rectangle([x * SCALE, y * SCALE, (x + w) * SCALE, (y + h) * SCALE],
                                radius=r * SCALE, fill=fill)
        elif kind == "poly":
            pts, fill = args
            d.polygon([(a * SCALE, b * SCALE) for a, b in pts], fill=fill)
    return im if size == MASTER else im.resize((size, size), Image.Resampling.LANCZOS)


def write_ico(path, images):
    """BMP(DIB) 内核 ICO，兼容 Windows 桌面 / 任务栏 / NSIS 安装包。"""
    entries = sorted(images.items())
    out = bytearray(struct.pack("<HHH", 0, 1, len(entries)))
    blobs = []
    offset = 6 + 16 * len(entries)
    for size, im in entries:
        im = im.convert("RGBA")
        w = 0 if size == 256 else size
        h = 0 if size == 256 else size
        header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0,
                             size * size * 4, 0, 0, 0, 0)
        px = im.tobytes()
        bgra = bytearray(len(px))
        for i in range(0, len(px), 4):
            r, g, b, a = px[i], px[i + 1], px[i + 2], px[i + 3]
            bgra[i:i + 4] = bytes((b, g, r, a))
        rows = [bytes(bgra[y * size * 4:(y + 1) * size * 4]) for y in range(size - 1, -1, -1)]
        mask = ((size + 31) // 32) * 4
        blob = header + b"".join(rows) + bytes(mask * size)
        blobs.append(blob)
        out.extend(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(blob), offset))
        offset += len(blob)
    for b in blobs:
        out.extend(b)
    with open(path, "wb") as f:
        f.write(out)


def main():
    full, small = make_prims(False), make_prims(True)
    ico_map = {sz: render(small if sz <= 32 else full, sz)
               for sz in [16, 24, 32, 48, 64, 128, 256]}
    ico_path = os.path.join(ROOT, "app", "assets", "icon.ico")
    write_ico(ico_path, ico_map)
    render(full, 256).save(os.path.join(ROOT, "docs", "assets", "icon-256.png"))
    render(full, 64).save(os.path.join(ROOT, "docs", "assets", "icon-64.png"))
    print("icon ok:", ico_path, os.path.getsize(ico_path), "bytes",
          "sizes:", sorted(ico_map.keys()))


if __name__ == "__main__":
    main()
