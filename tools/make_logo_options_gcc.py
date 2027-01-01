# -*- coding: utf-8 -*-
"""票搭子图标方案 · 第四组：参考 GCC（杏色椭圆章 + 上方主图形 + 下方粗体字母，扁平高清化）。"""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_logo_options import (ROOT, WHITE, SIZES,
                               rr, circle, ellipse, text, poly,
                               render, to_svg, write_ico, horizontal_logo, comparison_board)

PEACH = "#FFD9B8"
INK = "#231F1C"
ORANGE = "#F28C1A"
LIGHT = "#FFB35C"
GRAY = "#9B8A73"
MUZZLE = "#EADCC8"

# ---------------- 第四组（256×256 逻辑坐标） ----------------

def scheme_j(small=False):
    """方案 J：最像 GCC 排版 —— 杏色椭圆章 + 上方票徽 + 下方 PDZ 三字母。"""
    if small:
        return [
            rr(0, 0, 256, 256, 56, PEACH),
            rr(50, 54, 156, 148, 14, WHITE),
            poly([(162, 54), (206, 54), (206, 98)], ORANGE),
            rr(76, 112, 100, 20, 10, INK),
        ]
    return [
        ellipse(128, 128, 102, 124, PEACH),
        rr(72, 40, 112, 90, 12, INK),
        rr(79, 47, 98, 76, 8, WHITE),
        poly([(148, 47), (177, 47), (177, 76)], ORANGE),
        poly([(148, 47), (177, 76), (148, 76)], LIGHT),
        rr(93, 76, 54, 9, 4, INK),
        rr(93, 96, 36, 9, 4, INK),
        text(128, 186, "PDZ", 52, INK, True),
    ]


def scheme_k(small=False):
    """方案 K：扁平几何致敬 GNU 牛羚 —— 保留杏色椭圆 + 牛头 + 橙角，去掉复杂线条。"""
    base = [
        ellipse(128, 128, 102, 124, PEACH),
        poly([(66, 78), (48, 40), (94, 60)], WHITE),
        poly([(190, 78), (208, 40), (162, 60)], WHITE),
        poly([(96, 64), (128, 36), (160, 64)], ORANGE),
        poly([(82, 72), (174, 72), (162, 148), (128, 170), (94, 148)], GRAY),
    ]
    if small:
        return [
            rr(0, 0, 256, 256, 56, PEACH),
            poly([(54, 86), (30, 36), (96, 64)], WHITE),
            poly([(202, 86), (226, 36), (160, 64)], WHITE),
            poly([(90, 70), (128, 32), (166, 70)], ORANGE),
            poly([(70, 76), (186, 76), (172, 174), (128, 200), (84, 174)], GRAY),
        ]
    return base + [
        poly([(82, 82), (60, 96), (90, 106)], GRAY),
        poly([(174, 82), (196, 96), (166, 106)], GRAY),
        circle(112, 108, 6, INK),
        circle(144, 108, 6, INK),
        ellipse(128, 144, 22, 16, MUZZLE),
        circle(121, 142, 3, INK),
        circle(135, 142, 3, INK),
        text(128, 196, "PDZ", 46, INK, True),
    ]


def scheme_l(small=False):
    """方案 L：取 GCC 杏橙配色 + 复古粗黑描边，主体换成票搭子的票据。"""
    if small:
        return [
            rr(0, 0, 256, 256, 56, PEACH),
            rr(44, 52, 168, 152, 14, WHITE),
            poly([(176, 52), (212, 52), (212, 88)], ORANGE),
            rr(70, 110, 110, 22, 11, INK),
        ]
    return [
        rr(0, 0, 256, 256, 56, PEACH),
        rr(38, 40, 180, 132, 14, INK),
        rr(46, 48, 164, 116, 10, WHITE),
        poly([(176, 48), (210, 48), (210, 82)], ORANGE),
        poly([(176, 48), (210, 82), (176, 82)], LIGHT),
        rr(66, 84, 98, 12, 6, INK),
        rr(66, 112, 66, 12, 6, ORANGE),
        text(128, 212, "票搭子", 44, INK, True),
    ]


GCC_SCHEMES = [
    dict(key="J", name="方案 J · 杏色椭圆章", tag="最像 GCC：椭圆 + 上方徽记 + 下方 PDZ",
         note="沿用 GCC 的杏色椭圆章与三字母排版，上方换成票徽。\n复古亲和，16px 小图标改成方底放大票徽保清晰。",
         fn=scheme_j, swatches=[PEACH, INK, ORANGE]),
    dict(key="K", name="方案 K · 几何牛羚", tag="致敬 GNU 牛羚，扁平几何化",
         note="把 GCC 的牛羚头改成纯色块几何，保留杏色椭圆与橙角。\n如果你喜欢 GCC 的吉祥物感，这版最直接。",
         fn=scheme_k, swatches=[PEACH, GRAY, ORANGE]),
    dict(key="L", name="方案 L · 粗描边票据", tag="取 GCC 杏橙配色 + 粗黑轮廓，主体是票据",
         note="杏色底、粗黑描边白票、橙折角，下方是票搭子。\n有 GCC 的手绘复古味，一眼还是票据软件。",
         fn=scheme_l, swatches=[PEACH, WHITE, INK]),
]


def main():
    out = os.path.join(ROOT, "outputs", "票搭子_图标方案_第四组")
    os.makedirs(out, exist_ok=True)
    for sc in GCC_SCHEMES:
        folder = os.path.join(out, "方案" + sc["key"])
        os.makedirs(folder, exist_ok=True)
        full, small = sc["fn"](False), sc["fn"](True)
        for sz in SIZES:
            render(small if sz <= 32 else full, sz).save(os.path.join(folder, "icon-%d.png" % sz))
        ico_map = {sz: render(small if sz <= 32 else full, sz)
                   for sz in [16, 24, 32, 48, 64, 128, 256]}
        write_ico(os.path.join(folder, "icon.ico"), ico_map)
        with open(os.path.join(folder, "icon.svg"), "w", encoding="utf-8") as f:
            f.write(to_svg(full))
        horizontal_logo(full, os.path.join(folder, "logo-horizontal.png"))
        print("方案", sc["key"], "ok ->", folder)
    comparison_board(
        os.path.join(out, "票搭子_图标方案对比_第四组.png"),
        schemes=GCC_SCHEMES,
        title="票搭子 · 图标方案（第四组 · 参考 GCC · 3 选 1）",
        subtitle="取 GCC 的杏色椭圆章 / 牛羚符号 / 粗黑轮廓与三字母排版，全部扁平高清化",
        footer="每套交付：SVG 矢量源文件 · 9 种尺寸高清 PNG · Windows 多尺寸 ICO · 横版 Logo（16/24/32 单独简化）",
    )
    print("对比图 ok")


if __name__ == "__main__":
    main()
