# -*- coding: utf-8 -*-
"""生成应用图标：藏青底 + 2x2 发票拼版四格，其中一格琥珀色。输出 app/assets/icon.ico 与 docs/assets/icon-256.png"""
import os
from PIL import Image, ImageDraw

NAVY = (36, 66, 95, 255)
WHITE = (255, 255, 255, 255)
AMBER = (200, 137, 46, 255)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def make(size):
    s = size
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=NAVY)
    pad = int(s * 0.19)
    gap = int(s * 0.065)
    tw = (s - 2 * pad - gap) // 2
    tr = max(1, int(s * 0.035))
    for row in range(2):
        for col in range(2):
            x = pad + col * (tw + gap)
            y = pad + row * (tw + gap)
            fill = AMBER if (row == 1 and col == 1) else WHITE
            d.rounded_rectangle([x, y, x + tw, y + tw], radius=tr, fill=fill)
            # 票面两条横线，价签感
            lx0 = x + int(tw * 0.22)
            lx1 = x + int(tw * 0.78)
            ly = y + int(tw * 0.38)
            lh = max(1, int(tw * 0.075))
            line = NAVY if fill == WHITE else WHITE
            d.rounded_rectangle([lx0, ly, lx1, ly + lh], radius=lh // 2, fill=line)
            d.rounded_rectangle([lx0, ly + int(tw * 0.22), x + int(tw * 0.58), ly + int(tw * 0.22) + lh], radius=lh // 2, fill=line)
    return im


def main():
    big = make(256)
    ico_path = os.path.join(ROOT, "app", "assets", "icon.ico")
    big.save(ico_path, sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
    png_path = os.path.join(ROOT, "docs", "assets", "icon-256.png")
    big.save(png_path)
    png64 = os.path.join(ROOT, "docs", "assets", "icon-64.png")
    make(64).save(png64)
    print("icon ok:", ico_path, os.path.getsize(ico_path), "bytes")


if __name__ == "__main__":
    main()
