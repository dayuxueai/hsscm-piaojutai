# -*- coding: utf-8 -*-
"""票搭子图标方案 · 第三组：夹子 / 锯齿票根 / 对勾，三个全新符号方向。"""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_logo_options import (ROOT, WHITE, NAVY, SIZES,
                               rr, circle, poly, capsule, render, to_svg,
                               write_ico, horizontal_logo, comparison_board)

DEEP_BLUE = "#1857C8"
ORANGE = "#FF8A1E"
TEAL = "#0FA88F"
AMBER = "#FF9F1C"

# ---------------- 第三组（256×256 逻辑坐标） ----------------

def scheme_g(small=False):
    """方案 G：票夹扣 —— 橙色夹子把白票搭住，直接点题「票搭子」。"""
    base = [
        rr(0, 0, 256, 256, 58, DEEP_BLUE),
        rr(48, 88, 160, 124, 14, WHITE),
    ]
    # 橙色 ∩ 形夹扣（三条圆角实心块拼成，避免圆头线段形成「皇冠」凸包）
    clip = [
        rr(84, 42, 88, 32, 12, ORANGE),
        rr(84, 62, 28, 64, 8, ORANGE),
        rr(144, 62, 28, 64, 8, ORANGE),
    ]
    if small:
        return base + clip
    return base + clip + [
        rr(72, 132, 72, 12, 6, DEEP_BLUE),
        rr(72, 158, 48, 12, 6, DEEP_BLUE),
    ]


def scheme_h(small=False):
    """方案 H：锯齿票根 —— 青绿底 + 白色带撕口票据，一眼看出发票。"""
    base = [
        rr(0, 0, 256, 256, 58, TEAL),
        rr(42, 66, 150, 124, 16, WHITE),
        circle(192, 96, 13 if small else 9, TEAL),
        circle(192, 160, 13 if small else 9, TEAL),
    ]
    if small:
        return base + [rr(64, 110, 96, 20, 10, TEAL)]
    return base + [
        circle(192, 128, 9, TEAL),
        rr(66, 104, 86, 12, 6, TEAL),
        rr(66, 136, 48, 12, 6, AMBER),
    ]


def scheme_i(small=False):
    """方案 I：对勾票签 —— 藏青底 + 白色粗对勾 + 橙色票角，表示「票已对上」。"""
    w = 34 if small else 28
    base = [
        rr(0, 0, 256, 256, 58, NAVY),
        rr(48, 56, 62, 52, 10, ORANGE),
        capsule(58, 142, 108, 192, w, WHITE),
        capsule(108, 192, 198, 90, w, WHITE),
    ]
    if small:
        return base
    return base + [rr(62, 76, 34, 10, 5, WHITE)]


V3_SCHEMES = [
    dict(key="G", name="方案 G · 票夹扣", tag="点题「搭」：橙色夹子把白票搭住",
         note="深蓝底上一张白票，橙色夹子从上方扣住。\n把「票搭子」的搭字画出来，动作感最强。",
         fn=scheme_g, swatches=[DEEP_BLUE, WHITE, ORANGE]),
    dict(key="H", name="方案 H · 锯齿票根", tag="点题「票」：白色撕口票根",
         note="青绿底 + 白色票据右侧两道撕口，像真实票根。\n颜色鲜活、轮廓独特，一眼认出是发票。",
         fn=scheme_h, swatches=[TEAL, WHITE, AMBER]),
    dict(key="I", name="方案 I · 对勾票签", tag="点题「对上」：白对勾 + 橙色票签",
         note="藏青底上一个醒目白对勾，左上角橙色小票签。\n最贴合「对账 / 票据核对」，小图标极利落。",
         fn=scheme_i, swatches=[NAVY, WHITE, ORANGE]),
]


def main():
    out = os.path.join(ROOT, "outputs", "票搭子_图标方案_第三组")
    os.makedirs(out, exist_ok=True)
    for sc in V3_SCHEMES:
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
        os.path.join(out, "票搭子_图标方案对比_第三组.png"),
        schemes=V3_SCHEMES,
        title="票搭子 · 图标方案（第三组 · 3 选 1）",
        subtitle="换三个全新符号：夹子 / 锯齿票根 / 对勾 · 扁平高饱和 · 16/24/32 小图标单独重绘",
        footer="每套交付：SVG 矢量源文件 · 9 种尺寸高清 PNG · Windows 多尺寸 ICO · 横版 Logo（零渐变零投影）",
    )
    print("对比图 ok")


if __name__ == "__main__":
    main()
