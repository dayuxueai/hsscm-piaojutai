# -*- coding: utf-8 -*-
"""票搭子图标 · 方案 G 家族延伸三版：深蓝底 + 白票 + 橙色扣件（长尾夹 / 回形针 / 活页环）。
延续 G 的「一个动作 + 三个纯色块、无文字、无细线」思路，便于传播与小尺寸识别。
"""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_logo_options import (ROOT, WHITE, SIZES,
                               rr, poly, capsule, arc_band,
                               render, to_svg, write_ico, horizontal_logo, comparison_board)

DEEP_BLUE = "#1857C8"
ORANGE = "#FF8A1E"

# ---------------- G 家族（256×256 逻辑坐标） ----------------

def scheme_m(small=False):
    """方案 M · 长尾夹：经典燕尾夹两翼把白票夹住。"""
    wings = [
        poly([(98, 74), (58, 24), (78, 18), (118, 66)], WHITE),
        poly([(158, 74), (198, 24), (178, 18), (138, 66)], WHITE),
    ]
    if small:
        return [
            rr(0, 0, 256, 256, 58, DEEP_BLUE),
            poly([(96, 76), (50, 22), (76, 16), (122, 66)], WHITE),
            poly([(160, 76), (206, 22), (180, 16), (134, 66)], WHITE),
            rr(48, 104, 160, 108, 14, WHITE),
            rr(84, 60, 88, 62, 10, ORANGE),
            rr(72, 150, 100, 20, 10, DEEP_BLUE),
        ]
    return [
        rr(0, 0, 256, 256, 58, DEEP_BLUE),
    ] + wings + [
        rr(48, 96, 160, 116, 14, WHITE),
        rr(88, 62, 80, 58, 10, ORANGE),
        rr(72, 134, 72, 12, 6, DEEP_BLUE),
        rr(72, 162, 48, 12, 6, DEEP_BLUE),
    ]


def scheme_n(small=False):
    """方案 N · 回形针：一枚橙色回形针把白票别住。"""
    if small:
        return [
            rr(0, 0, 256, 256, 58, DEEP_BLUE),
            rr(48, 96, 160, 120, 14, WHITE),
            capsule(172, 56, 172, 156, 24, ORANGE),
            capsule(172, 156, 116, 156, 24, ORANGE),
        ]
    return [
        rr(0, 0, 256, 256, 58, DEEP_BLUE),
        rr(48, 88, 160, 128, 14, WHITE),
        rr(68, 122, 44, 10, 5, DEEP_BLUE),
        rr(68, 148, 32, 10, 5, DEEP_BLUE),
        # 橙色回形针：四条实心直块围成闭环 + 内芯一条，孔洞自然透出白票
        rr(120, 58, 52, 16, 4, ORANGE),
        rr(120, 158, 52, 16, 4, ORANGE),
        rr(120, 58, 16, 116, 4, ORANGE),
        rr(156, 58, 16, 116, 4, ORANGE),
        rr(142, 78, 12, 76, 6, ORANGE),
    ]


def scheme_o(small=False):
    """方案 O · 活页环：橙色圆环把白票左上角扣住。"""
    if small:
        return [
            rr(0, 0, 256, 256, 58, DEEP_BLUE),
            rr(48, 72, 160, 140, 14, WHITE),
            arc_band(88, 80, 46, 22, 0, 360, ORANGE, 72),
            rr(84, 152, 100, 20, 10, DEEP_BLUE),
        ]
    return [
        rr(0, 0, 256, 256, 58, DEEP_BLUE),
        rr(56, 76, 152, 136, 14, WHITE),
        rr(80, 144, 80, 12, 6, DEEP_BLUE),
        rr(80, 172, 52, 12, 6, DEEP_BLUE),
        arc_band(88, 84, 40, 20, 0, 360, ORANGE, 72),
    ]


G_FAMILY = [
    dict(key="M", name="方案 M · 长尾夹", tag="最经典：燕尾夹两翼夹住白票",
         note="G 的近亲升级：深蓝底 + 白票 + 橙色长尾夹。\n白色夹翼向上张开，动作最明确、很好记。",
         fn=scheme_m, swatches=[DEEP_BLUE, WHITE, ORANGE]),
    dict(key="N", name="方案 N · 回形针", tag="最通用：回形针别住白票",
         note="橙色回形针从右侧别住白票，是「整理票据」的\n通用符号，轮廓简洁、跨文化传播无门槛。",
         fn=scheme_n, swatches=[DEEP_BLUE, WHITE, ORANGE]),
    dict(key="O", name="方案 O · 活页环", tag="最利落：橙色圆环扣住票角",
         note="一枚粗橙圆环套在白票左上角，像活页装订。\n元素最少、小尺寸最干净，做头像也合适。",
         fn=scheme_o, swatches=[DEEP_BLUE, WHITE, ORANGE]),
]


def main():
    out = os.path.join(ROOT, "outputs", "票搭子_图标方案_G家族")
    os.makedirs(out, exist_ok=True)
    for sc in G_FAMILY:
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
        os.path.join(out, "票搭子_图标方案对比_G家族.png"),
        schemes=G_FAMILY,
        title="票搭子 · 方案 G 家族延伸（3 选 1）",
        subtitle="延续 G 的「深蓝底 + 白票 + 橙色扣件」：扁平、简洁、无文字、易传播",
        footer="每套交付：SVG 矢量源文件 · 9 种尺寸高清 PNG · Windows 多尺寸 ICO · 横版 Logo（16/24/32 单独简化）",
    )
    print("对比图 ok")


if __name__ == "__main__":
    main()
