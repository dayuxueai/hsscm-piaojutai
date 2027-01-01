# -*- coding: utf-8 -*-
"""票搭子图标方案生成器：三套扁平化矢量级高清方案。
每套输出：SVG 矢量源文件、16/24/32/48/64/128/256/512/1024 PNG、多尺寸优化 ICO、横版 logo。
小尺寸（<=32）使用专门简化的图形，而不是把大图硬缩小。
"""
import math
import os
import struct
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "outputs", "票搭子_图标方案")
FONT_BD = "C:/Windows/Fonts/msyhbd.ttc"
FONT_RG = "C:/Windows/Fonts/msyh.ttc"

NAVY = "#24425F"
NAVY_DARK = "#1D3550"
BLUE = "#1B6FD6"
AMBER = "#E5A030"
AMBER_DEEP = "#C8892E"
WHITE = "#FFFFFF"
GRAY = "#6B7480"


def hx(c):
    c = c.lstrip("#")
    return (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 255)


def rr(x, y, w, h, r, fill):
    return ("rr", (x, y, w, h, r, fill))


def circle(cx, cy, r, fill):
    return ("circle", (cx, cy, r, fill))


def ellipse(cx, cy, rx, ry, fill):
    return ("ellipse", (cx, cy, rx, ry, fill))


def text(cx, cy, s, size, fill, bold=True):
    return ("text", (cx, cy, s, size, fill, bold))


def poly(points, fill):
    return ("poly", (points, fill))


def arc_band(cx, cy, ro, ri, a0, a1, fill, steps=64):
    """圆环扇带（角度制，-90 为正上，90 为正下），右侧半环用于 P 字碗部。"""
    pts = []
    for i in range(steps + 1):
        a = math.radians(a0 + (a1 - a0) * i / steps)
        pts.append((cx + ro * math.cos(a), cy + ro * math.sin(a)))
    for i in range(steps, -1, -1):
        a = math.radians(a0 + (a1 - a0) * i / steps)
        pts.append((cx + ri * math.cos(a), cy + ri * math.sin(a)))
    return poly(pts, fill)


def capsule(x1, y1, x2, y2, width, fill, steps=20):
    """圆头粗线段（扁平几何勾号/线条）。"""
    dx, dy = x2 - x1, y2 - y1
    ang = math.atan2(dy, dx)
    r = width / 2.0
    pts = []
    for i in range(steps + 1):
        a = ang + math.pi / 2 + math.pi * i / steps
        pts.append((x2 + r * math.cos(a), y2 + r * math.sin(a)))
    for i in range(steps + 1):
        a = ang - math.pi / 2 + math.pi * i / steps
        pts.append((x1 + r * math.cos(a), y1 + r * math.sin(a)))
    return poly(pts, fill)


# ---------------- 三套方案（256×256 逻辑坐标） ----------------

def scheme_a(small=False):
    """方案 A：P 字搭扣 —— 单字母大标，最贴近 WPS 的识别逻辑。"""
    bg = NAVY
    if small:
        return [
            rr(0, 0, 256, 256, 56, bg),
            rr(74, 42, 44, 172, 14, WHITE),
            arc_band(114, 102, 64, 22, -90, 90, WHITE),
            circle(128, 102, 13, AMBER),
        ]
    return [
        rr(0, 0, 256, 256, 56, bg),
        rr(82, 52, 36, 152, 12, WHITE),
        arc_band(118, 104, 56, 24, -90, 90, WHITE),
        circle(130, 104, 9, AMBER),
    ]


def scheme_b(small=False):
    """方案 B：叠票 —— 一张白票 + 琥珀票角，一眼看懂用途。"""
    bg = BLUE
    base = [
        rr(0, 0, 256, 256, 56, bg),
        rr(72, 44, 138, 158, 16, AMBER),
        rr(46, 66, 138, 158, 16, WHITE),
    ]
    if small:
        return base + [rr(70, 104, 82, 18, 9, BLUE)]
    return base + [
        rr(68, 100, 82, 12, 6, BLUE),
        rr(68, 126, 56, 12, 6, BLUE),
        circle(150, 186, 15, AMBER),
    ]


def scheme_c(small=False):
    """方案 C：2×2 拼版 —— 现有品牌基因升级，呼应打印拼版核心。"""
    bg = NAVY
    pad, gap = (36, 14) if small else (42, 16)
    tw = (256 - 2 * pad - gap) / 2.0
    rad = 10 if small else 12
    items = [rr(0, 0, 256, 256, 56, bg)]
    for row in range(2):
        for col in range(2):
            x = pad + col * (tw + gap)
            y = pad + row * (tw + gap)
            is_amber = (row == 1 and col == 1)
            items.append(rr(x, y, tw, tw, rad, AMBER if is_amber else WHITE))
    if not small:
        # 琥珀格内白色对勾：拼好了 / 已归位
        x = pad + tw + gap
        y = pad + tw + gap
        items.append(capsule(x + 18, y + 41, x + 33, y + 56, 10, WHITE))
        items.append(capsule(x + 33, y + 56, x + 62, y + 24, 10, WHITE))
    return items


SCHEMES = [
    dict(key="A", name="方案 A · P 字搭扣", tag="最像 WPS：单字母大标 + 琥珀搭扣",
         note="取「票」拼音首字母 P，碗里的琥珀圆点像把票据别住的搭扣。\n图形最少、轮廓最强，桌面和任务栏都最利落。",
         fn=scheme_a, swatches=[NAVY, WHITE, AMBER]),
    dict(key="B", name="方案 B · 叠票", tag="最直白：一张白票 + 琥珀票角",
         note="白票压在琥珀票上，一眼就知道是管票据的软件；\n蓝色底更亮、更接近 WPS 的商务蓝。",
         fn=scheme_b, swatches=[BLUE, WHITE, AMBER]),
    dict(key="C", name="方案 C · 2×2 拼版", tag="延续现有：四格拼版升级版",
         note="保留现在「2×2 拼版」的识别基因，去掉小细线，\n右下琥珀格加对勾表示「拼好了」，更呼应打印功能。",
         fn=scheme_c, swatches=[NAVY, WHITE, AMBER_DEEP]),
]

SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]


def render(prims, size, master=1024):
    """先按 1024 矢量级超采样绘制，再 LANCZOS 缩到目标尺寸。"""
    scale = master / 256.0
    im = Image.new("RGBA", (master, master), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for kind, args in prims:
        if kind == "rr":
            x, y, w, h, r, fill = args
            d.rounded_rectangle([x * scale, y * scale, (x + w) * scale, (y + h) * scale],
                                radius=r * scale, fill=hx(fill))
        elif kind == "circle":
            cx, cy, r, fill = args
            d.ellipse([(cx - r) * scale, (cy - r) * scale, (cx + r) * scale, (cy + r) * scale],
                      fill=hx(fill))
        elif kind == "ellipse":
            cx, cy, rx, ry, fill = args
            d.ellipse([(cx - rx) * scale, (cy - ry) * scale, (cx + rx) * scale, (cy + ry) * scale],
                      fill=hx(fill))
        elif kind == "text":
            cx, cy, s, sz, fill, bold = args
            f = font(FONT_BD if bold else FONT_RG, max(1, int(sz * scale)))
            box = d.textbbox((0, 0), s, font=f)
            tw, th = box[2] - box[0], box[3] - box[1]
            d.text((cx * scale - tw / 2 - box[0], cy * scale - th / 2 - box[1]),
                   s, font=f, fill=hx(fill))
        elif kind == "poly":
            pts, fill = args
            d.polygon([(p[0] * scale, p[1] * scale) for p in pts], fill=hx(fill))
    if size == master:
        return im
    return im.resize((size, size), Image.Resampling.LANCZOS)


def to_svg(prims):
    lines = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="1024" height="1024">']
    for kind, args in prims:
        if kind == "rr":
            x, y, w, h, r, fill = args
            lines.append('  <rect x="%g" y="%g" width="%g" height="%g" rx="%g" fill="%s"/>'
                         % (x, y, w, h, r, fill))
        elif kind == "circle":
            cx, cy, r, fill = args
            lines.append('  <circle cx="%g" cy="%g" r="%g" fill="%s"/>' % (cx, cy, r, fill))
        elif kind == "ellipse":
            cx, cy, rx, ry, fill = args
            lines.append('  <ellipse cx="%g" cy="%g" rx="%g" ry="%g" fill="%s"/>' % (cx, cy, rx, ry, fill))
        elif kind == "text":
            cx, cy, s, sz, fill, bold = args
            lines.append('  <text x="%g" y="%g" font-family="Microsoft YaHei,sans-serif" '
                         'font-size="%g" font-weight="%s" fill="%s" text-anchor="middle" '
                         'dominant-baseline="central">%s</text>'
                         % (cx, cy + sz * 0.04, sz, "900" if bold else "400", fill, s))
        elif kind == "poly":
            pts, fill = args
            p = " ".join("%.2f,%.2f" % (a, b) for a, b in pts)
            lines.append('  <polygon points="%s" fill="%s"/>' % (p, fill))
    lines.append("</svg>")
    return "\n".join(lines) + "\n"


def write_ico(path, images_by_size):
    """手工写 BMP(DIB) 内核的 ICO，最大兼容性（Windows / electron-builder / NSIS）。"""
    entries = sorted(images_by_size.items())
    out = bytearray(struct.pack("<HHH", 0, 1, len(entries)))
    blobs = []
    offset = 6 + 16 * len(entries)
    for size, im in entries:
        im = im.convert("RGBA")
        w = 0 if size == 256 else size
        h = 0 if size == 256 else size
        # BITMAPINFOHEADER + BGRA 自下而上 + AND mask
        header = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0,
                             size * size * 4, 0, 0, 0, 0)
        px = im.tobytes()
        bgra = bytearray(len(px))
        for i in range(0, len(px), 4):
            r, g, b, a = px[i], px[i + 1], px[i + 2], px[i + 3]
            bgra[i:i + 4] = bytes((b, g, r, a))
        rows = []
        for y in range(size - 1, -1, -1):
            rows.append(bytes(bgra[y * size * 4:(y + 1) * size * 4]))
        mask_row = ((size + 31) // 32) * 4
        blob = header + b"".join(rows) + bytes(mask_row * size)
        blobs.append(blob)
        out.extend(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(blob), offset))
        offset += len(blob)
    for b in blobs:
        out.extend(b)
    with open(path, "wb") as f:
        f.write(out)


def font(path, size):
    return ImageFont.truetype(path, size)


def horizontal_logo(prims, path):
    W, H = 1600, 400
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    icon = render(prims, 320)
    im.alpha_composite(icon, (40, 40))
    f1 = font(FONT_BD, 140)
    f2 = font(FONT_RG, 40)
    d.text((410, 66), "票搭子", font=f1, fill=hx(NAVY_DARK))
    d.text((416, 246), "票据整理 · 拼版打印 · 两本账分开管", font=f2, fill=hx(GRAY))
    im.save(path)


def draw_centered(d, xy, text, f, fill):
    box = d.textbbox((0, 0), text, font=f)
    tw, th = box[2] - box[0], box[3] - box[1]
    d.text((xy[0] - tw / 2, xy[1] - th / 2 - box[1]), text, font=f, fill=fill)


def wrap_text(d, text, f, max_w):
    lines = []
    for para in text.split("\n"):
        cur = ""
        for ch in para:
            if d.textlength(cur + ch, font=f) > max_w and cur:
                lines.append(cur)
                cur = ch
            else:
                cur += ch
        if cur:
            lines.append(cur)
    return lines


def comparison_board(out_path, schemes=None, title="票搭子 · 图标方案对比（3 选 1）",
                     subtitle="扁平化 · 矢量级高清 · 16 / 24 / 32 任务栏小图标单独重绘简化（非大图硬缩）",
                     footer="每套都会交付：SVG 矢量源文件 · 9 种尺寸高清 PNG · Windows 多尺寸 ICO · 横版 Logo（落地页/关于页）"):
    schemes = schemes or SCHEMES
    W, H = 1560, 1090
    bg = "#F3F5F8"
    im = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(im)
    f_title = font(FONT_BD, 44)
    f_sub = font(FONT_RG, 22)
    f_name = font(FONT_BD, 28)
    f_tag = font(FONT_RG, 19)
    f_note = font(FONT_RG, 18)
    f_lbl = font(FONT_RG, 15)
    f_desk = font(FONT_BD, 19)

    d.text((56, 40), title, font=f_title, fill=hx(NAVY_DARK))
    d.text((58, 104), subtitle, font=f_sub, fill=hx(GRAY))

    col_w, gap, x0 = 464, 28, 56
    top = 166
    card_h = 820

    for i, sc in enumerate(schemes):
        cx = x0 + i * (col_w + gap)
        d.rounded_rectangle([cx, top, cx + col_w, top + card_h], radius=20,
                            fill="#FFFFFF", outline="#E3E8EE", width=2)
        d.text((cx + 26, top + 24), sc["name"], font=f_name, fill=hx(NAVY_DARK))
        d.text((cx + 26, top + 66), sc["tag"], font=f_tag, fill=hx(GRAY))

        # 1) 桌面图标模拟（浅色桌面 + 160px 高清图标 + 名称）
        dy = top + 116
        d.rounded_rectangle([cx + 20, dy, cx + col_w - 20, dy + 286], radius=14, fill="#E9EEF4")
        d.text((cx + 36, dy + 12), "桌面大图标（256 / 512 / 1024 高清）", font=f_lbl, fill=hx(GRAY))
        ico160 = render(sc["fn"](False), 160, 640)
        im.paste(ico160, (cx + (col_w - 160) // 2, dy + 50), ico160)
        draw_centered(d, (cx + col_w // 2, dy + 244), "票搭子", f_desk, hx(NAVY_DARK))

        # 2) 任务栏小图标（深色条，真实 16/24/32 尺寸）
        ty = dy + 304
        d.rounded_rectangle([cx + 20, ty, cx + col_w - 20, ty + 158], radius=12, fill="#1B2330")
        d.text((cx + 36, ty + 12), "电脑底部任务栏（真实 1:1 像素尺寸）", font=f_lbl, fill="#AAB6C6")
        for sz, lx in [(16, cx + 62), (24, cx + 176), (32, cx + 310)]:
            sico = render(sc["fn"](sz <= 32), sz)
            bx = lx + (48 - sz) // 2
            im.paste(sico, (bx, ty + 60), sico)
            draw_centered(d, (lx + 24, ty + 126), "%d px" % sz, f_lbl, "#AAB6C6")
            if sz != 32:
                d.text((lx + 60, ty + 66), "|", font=f_lbl, fill="#5B687A")

        # 3) 16px 放大四倍检查像素干净度
        zy = ty + 174
        small16 = render(sc["fn"](True), 16)
        zoom = small16.resize((64, 64), Image.Resampling.NEAREST)
        im.paste(zoom, (cx + 26, zy), zoom)
        d.text((cx + 104, zy + 6), "16px 放大 4×", font=f_lbl, fill=hx(NAVY_DARK))
        d.text((cx + 104, zy + 30), "看边缘是否干净", font=f_lbl, fill=hx(GRAY))
        for j, sw in enumerate(sc["swatches"]):
            d.rounded_rectangle([cx + col_w - 44 - j * 34, zy + 12,
                                 cx + col_w - 20 - j * 34, zy + 36], radius=6, fill=hx(sw))

        # 4) 说明（自动换行，不裁字）
        ny = zy + 84
        d.line([cx + 26, ny, cx + col_w - 26, ny], fill="#E8ECF1", width=1)
        lines = wrap_text(d, sc["note"], f_note, col_w - 52)
        for k, line in enumerate(lines):
            d.text((cx + 26, ny + 18 + k * 30), line, font=f_note, fill="#475569")

    d.text((58, H - 80), footer, font=f_tag, fill=hx(NAVY_DARK))
    d.text((58, H - 46), "选定后，我直接替换安装包图标、桌面图标、任务栏小图标与落地页 Logo，并重新打包。",
           font=f_tag, fill=hx(GRAY))
    im.save(out_path)


def main():
    os.makedirs(OUT, exist_ok=True)
    board_imgs = {}
    for sc in SCHEMES:
        folder = os.path.join(OUT, "方案" + sc["key"])
        os.makedirs(folder, exist_ok=True)
        full = sc["fn"](False)
        small = sc["fn"](True)
        for sz in SIZES:
            prims = small if sz <= 32 else full
            render(prims, sz).save(os.path.join(folder, "icon-%d.png" % sz))
        ico_map = {}
        for sz in [16, 24, 32, 48, 64, 128, 256]:
            ico_map[sz] = render(small if sz <= 32 else full, sz)
        write_ico(os.path.join(folder, "icon.ico"), ico_map)
        with open(os.path.join(folder, "icon.svg"), "w", encoding="utf-8") as f:
            f.write(to_svg(full))
        horizontal_logo(full, os.path.join(folder, "logo-horizontal.png"))
        board_imgs[sc["key"]] = (full, small)
        print("方案", sc["key"], "ok ->", folder)
    comparison_board(os.path.join(OUT, "票搭子_图标方案对比.png"))
    print("对比图 ok ->", os.path.join(OUT, "票搭子_图标方案对比.png"))


if __name__ == "__main__":
    main()
