# -*- coding: utf-8 -*-
"""票搭子图标方案 · WPS 风格三版。
参照 WPS 2021 视觉改版原则：高饱和圆角实底 + 单一超粗符号 + 纸张层叠/折角，零渐变零投影。
"""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_logo_options import (OUT, ROOT, WHITE, NAVY_DARK, GRAY, SIZES,
                               rr, circle, poly, arc_band, render, to_svg,
                               write_ico, horizontal_logo, comparison_board)

WPS_BLUE = "#2B7CF6"
WPS_ORANGE = "#FF6429"
WPS_AMBER = "#FF9F1C"
PEACH = "#FFD6BE"
EDGE = "#CDDCEF"

# ---------------- WPS 风格三版（256×256 逻辑坐标） ----------------

def scheme_d(small=False):
    """方案 D：WPS 蓝底 + 超粗白 P + 橙色纸角（最像 WPS Office 主图标）。"""
    base = [
        rr(0, 0, 256, 256, 58, WPS_BLUE),
        rr(66, 44, 48, 168, 14, WHITE),
        arc_band(cx=110, cy=104, ro=68, ri=24, a0=-90, a1=90, fill=WHITE),
    ]
    if small:
        return base + [poly([(114, 150), (178, 212), (114, 212)], WPS_AMBER)]
    return base + [poly([(114, 178), (154, 212), (114, 212)], WPS_AMBER)]


def scheme_e(small=False):
    """方案 E：WPS 橙红圆底 + 白色层叠纸票 + 折角（取其橙红主标与纸张层叠）。"""
    base = [
        rr(0, 0, 256, 256, 84, WPS_ORANGE),
        rr(68, 52, 136, 132, 14, PEACH),
        rr(48, 72, 144, 132, 14, WHITE),
        poly([(160, 72), (192, 72), (192, 104)], WPS_ORANGE),
        poly([(160, 72), (192, 104), (160, 104)], PEACH),
    ]
    if small:
        return base
    return base + [
        rr(72, 130, 86, 12, 6, WPS_ORANGE),
        rr(72, 156, 54, 12, 6, WPS_ORANGE),
    ]


def scheme_f(small=False):
    """方案 F：浅白底 + 蓝色超粗 P + 橙色角标（WPS 轻量浅底风，桌面清爽）。"""
    bg = [rr(0, 0, 256, 256, 58, EDGE), rr(8, 8, 240, 240, 50, WHITE)] if not small \
        else [rr(0, 0, 256, 256, 58, WHITE)]
    base = bg + [
        rr(58, 48, 46, 160, 12, WPS_BLUE),
        arc_band(cx=102, cy=104, ro=64, ri=22, a0=-90, a1=90, fill=WPS_BLUE),
        rr(146, 154, 52, 52, 12, WPS_ORANGE),
    ]
    return base


WPS_SCHEMES = [
    dict(key="D", name="方案 D · 蓝底白 P", tag="最像 WPS Office：蓝底 + 白字母 + 橙折角",
         note="WPS 蓝圆角底、白色超粗 P，底部橙色折角像卷起的票据纸。\n三个版本里和 WPS 桌面图标最同源，辨识度最高。",
         fn=scheme_d, swatches=[WPS_BLUE, WHITE, WPS_AMBER]),
    dict(key="E", name="方案 E · 橙红纸叠", tag="学 WPS 橙红主标 + 纸张层叠卷曲",
         note="橙红圆形底上两张白纸错开叠放，右上角折角。\n暖色最醒目，一眼看懂「整理票据」。",
         fn=scheme_e, swatches=[WPS_ORANGE, PEACH, WHITE]),
    dict(key="F", name="方案 F · 白底蓝 P", tag="浅底蓝字 + 橙色角标，最清爽",
         note="白色圆角底配亮蓝 P，右下橙色方角像贴好的票签。\n浅底在桌面更干净，在深色任务栏上反差最强。",
         fn=scheme_f, swatches=[WHITE, WPS_BLUE, WPS_ORANGE]),
]


def main():
    out = os.path.join(ROOT, "outputs", "票搭子_图标方案_WPS风")
    os.makedirs(out, exist_ok=True)
    for sc in WPS_SCHEMES:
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
        os.path.join(out, "票搭子_图标方案对比_WPS风.png"),
        schemes=WPS_SCHEMES,
        title="票搭子 · WPS 风格图标方案（3 选 1）",
        subtitle="参照 WPS 视觉原则：高饱和圆角实底 + 单个超粗符号 + 纸张层叠/折角，零渐变零投影",
        footer="每套交付：SVG 矢量源文件 · 9 种尺寸高清 PNG · Windows 多尺寸 ICO · 横版 Logo（16/24/32 单独简化重绘）",
    )
    print("对比图 ok")


if __name__ == "__main__":
    main()
