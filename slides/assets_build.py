# -*- coding: utf-8 -*-
"""OpsWharf 演示稿素材（浅色·蓝主题版）。

配色取自参考稿：白底 + #1668FF 主蓝 + #12B5A5 青绿 + #F58A2B 橙。
全部用 PIL 程序化绘制，无外部图床依赖。
"""
import math
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "assets")
SS = 2  # 超采样倍数

# ---- 主题色 ----
PAPER = (255, 255, 255)
CARD = (246, 250, 255)
BLUE = (22, 104, 255)      # #1668FF
BLUE_M = (92, 157, 255)    # #5C9DFF
BLUE_L = (199, 220, 255)   # #C7DCFF
BLUE_XL = (234, 241, 255)  # #EAF1FF
TEAL = (18, 181, 165)      # #12B5A5
ORANGE = (245, 138, 43)    # #F58A2B
INK = (31, 42, 61)         # #1F2A3D
BODY = (51, 63, 85)        # #333F55
DIM = (74, 86, 107)        # #4A566B
MUTE = (138, 148, 166)     # #8A94A6
WHITE = (255, 255, 255)
LINE_C = (222, 233, 248)

ACCENT = BLUE  # 兼容旧调用

FONT_R = r"C:\Windows\Fonts\msyh.ttc"
FONT_B = r"C:\Windows\Fonts\msyhbd.ttc"


def font(sz, bold=False):
    return ImageFont.truetype(FONT_B if bold else FONT_R, sz)


def ensure_dir():
    os.makedirs(ASSETS, exist_ok=True)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


# ---------------- 背景 ----------------
def _paper():
    return Image.new("RGBA", (960, 540), PAPER + (255,))


def _blob(im, box, color, alpha, blur):
    # 底色先铺满同色，避免高斯模糊把透明区的黑色混进 RGB 造成脏边
    layer = Image.new("RGBA", im.size, color + (0,))
    ImageDraw.Draw(layer).ellipse(box, fill=color + (alpha,))
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    return Image.alpha_composite(im, layer)


def make_bg():
    """内页底：白纸 + 右上淡蓝弧光 + 极浅网格。"""
    w, h = 960, 540
    im = _paper()
    im = _blob(im, [612, -300, 1220, 300], BLUE, 34, 90)      # 右上
    im = _blob(im, [780, 40, 1120, 380], BLUE_M, 26, 70)      # 右上内圈
    im = _blob(im, [-260, 320, 360, 820], BLUE_XL, 120, 110)  # 左下淡蓝
    im = _blob(im, [-160, 420, 260, 760], TEAL, 12, 90)       # 左下青

    # 细网格
    grid = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    for x in range(0, w, 40):
        gd.line([(x, 0), (x, h)], fill=BLUE + (6,))
    for y in range(0, h, 40):
        gd.line([(0, y), (w, y)], fill=BLUE + (6,))
    im = Image.alpha_composite(im, grid)

    im.convert("RGB").save(os.path.join(ASSETS, "bg_light.png"))


def make_bg_cover():
    """封面底：白纸 + 右上大蓝圆 + 左下淡青晕。"""
    w, h = 960, 540
    im = _paper()
    im = _blob(im, [560, -360, 1320, 320], BLUE, 40, 100)
    im = _blob(im, [742, 40, 1120, 420], BLUE_M, 34, 80)
    im = _blob(im, [-420, 300, 360, 1080], BLUE_XL, 150, 120)
    im = _blob(im, [-260, 380, 220, 860], TEAL, 16, 110)

    # 底部一条极浅的分隔带
    band = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(band).rectangle([0, 0, w, 6], fill=BLUE + (10,))
    im = Image.alpha_composite(im, band)

    im.convert("RGB").save(os.path.join(ASSETS, "bg_cover.png"))


# ---------------- 品牌标识：三线 · 星芒 ----------------
def star_poly(R, dip=0.46, rot=-90, n=4, steps=48):
    pts = []
    period = 2 * math.pi / n
    for k in range(n):
        a0 = math.radians(rot) + k * period
        a1 = a0 + period
        p0 = (R * math.cos(a0), R * math.sin(a0))
        p1 = (R * math.cos(a1), R * math.sin(a1))
        am = (a0 + a1) / 2
        mid = (dip * R * math.cos(am), dip * R * math.sin(am))
        c = (2 * mid[0] - 0.5 * (p0[0] + p1[0]),
             2 * mid[1] - 0.5 * (p0[1] + p1[1]))
        for i in range(steps):
            t = i / steps
            pts.append(((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p1[0],
                        (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p1[1]))
    return pts


def _seg_dist(p, a, b):
    ax, ay = a
    bx, by = b
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = 0 if L2 == 0 else max(0, min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2))
    qx, qy = ax + t * dx, ay + t * dy
    return math.hypot(p[0] - qx, p[1] - qy)


def _poly_dist(p, poly):
    return min(_seg_dist(p, poly[i], poly[(i + 1) % len(poly)]) for i in range(len(poly)))


def make_mark(size=512, color=BLUE, alpha=255, Rr=93, gap_r=68, wr=54, Lr=700,
              corner=None):
    """返回 RGBA 的三线·星芒标识（1024 几何等比缩放到 size）。"""
    S = size * 4
    cy = cx = S / 2
    K = S / 1024.0

    L = Lr * K
    w = wr * K
    R = Rr * K
    gap = gap_r * K
    poly = [(cx + x, cy + y) for x, y in star_poly(R, 0.46, -90, 4, 40)]

    Rc = L / math.sqrt(3)
    V = [(cx + Rc, cy),
         (cx - Rc / 2, cy - Rc * math.sqrt(3) / 2),
         (cx - Rc / 2, cy + Rc * math.sqrt(3) / 2)]

    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    for (vx, vy) in V:
        th = math.atan2(cy - vy, cx - vx)
        dist = math.hypot(cx - vx, cy - vy)
        ux, uy = math.cos(th), math.sin(th)
        px, py = -uy, ux

        def min_gap(reach):
            if corner is False:
                rr = dist - reach
                return _poly_dist((cx + math.cos(th) * rr, cy + math.sin(th) * rr), poly)
            best = 1e9
            for i in range(9):
                off = (i / 8 - 0.5) * w
                q = (vx + ux * reach + px * off, vy + uy * reach + py * off)
                best = min(best, _poly_dist(q, poly))
            return best

        lo, hi = 0.0, dist
        prev = 0.0
        for i in range(1, 241):
            r = dist * i / 240
            if min_gap(r) <= gap:
                lo, hi = prev, r
                break
            prev = r
        for _ in range(24):
            mid = (lo + hi) / 2
            if min_gap(mid) > gap:
                lo = mid
            else:
                hi = mid
        reach = (lo + hi) / 2
        ex, ey = vx + ux * reach, vy + uy * reach
        d.polygon([(vx + px * w / 2, vy + py * w / 2),
                   (vx - px * w / 2, vy - py * w / 2),
                   (ex - px * w / 2, ey - py * w / 2),
                   (ex + px * w / 2, ey + py * w / 2)], fill=color + (alpha,))
        d.ellipse([ex - w / 2, ey - w / 2, ex + w / 2, ey + w / 2], fill=color + (alpha,))

    st = Image.new("L", (S, S), 0)
    ImageDraw.Draw(st).polygon(poly, fill=alpha)
    st = st.filter(ImageFilter.GaussianBlur(R * 0.018))
    st = st.point(lambda v: alpha if v > alpha * 0.5 else 0)
    color_layer = Image.new("RGBA", (S, S), color + (255,))
    color_layer.putalpha(st)
    img = Image.alpha_composite(img, color_layer)

    return img.resize((size, size), Image.LANCZOS)


def make_logo_lockups():
    def lockup(h, name):
        mk = int(h * 0.72)
        mark = make_mark(mk * 2, BLUE, 255, Rr=150, gap_r=40, wr=60, Lr=620)
        mark = mark.resize((mk, mk), Image.LANCZOS)
        fs = int(h * 0.46)
        f = font(fs, True)
        text = "OpsWharf"
        gap = int(h * 0.20)
        tw = ImageDraw.Draw(Image.new("RGBA", (10, 10))).textlength(text, font=f)
        W = mk + gap + int(tw) + 2
        im = Image.new("RGBA", (W, h), (0, 0, 0, 0))
        im.alpha_composite(mark, (0, (h - mk) // 2))
        d = ImageDraw.Draw(im)
        d.text((mk + gap, h / 2 - 1), text, font=f, fill=INK, anchor="lm")
        im.save(os.path.join(ASSETS, name))

    lockup(72, "logo_lockup.png")
    lockup(116, "logo_big.png")
    make_mark(512, BLUE).save(os.path.join(ASSETS, "mark_blue.png"))
    make_mark(512, TEAL).save(os.path.join(ASSETS, "mark_teal.png"))
    make_mark(512, BLUE, 255, Rr=150, gap_r=40, wr=60, Lr=620).save(
        os.path.join(ASSETS, "mark_big.png"))


# ---------------- 插画 ----------------
def _canvas(w, h):
    im = Image.new("RGBA", (w * SS, h * SS), (0, 0, 0, 0))
    return im, ImageDraw.Draw(im, "RGBA")


def _save(im, name, w, h):
    im.resize((w, h), Image.LANCZOS).save(os.path.join(ASSETS, name))


def illo_cover():
    """三束光汇向星芒 + 同心光环：呼应标识（浅底版本）。"""
    w, h = 460, 400
    im, d = _canvas(w, h)
    S = SS
    cx, cy = 316 * S, 200 * S
    R = 58 * S

    # 同心光环：杆从环外射出，右侧被画幅裁掉读作半圆环
    for r, a, lw in ((152, 60, 2.2), (120, 100, 2.4), (90, 140, 2.6)):
        d.ellipse([cx - r * S, cy - r * S, cx + r * S, cy + r * S],
                  outline=BLUE_M + (a,), width=max(1, int(lw * S)))

    halo = Image.new("RGBA", im.size, BLUE_XL + (0,))
    hd = ImageDraw.Draw(halo)
    for r, a in ((116, 45), (84, 65), (58, 95)):
        hd.ellipse([cx - r * S, cy - r * S, cx + r * S, cy + r * S], fill=BLUE_XL + (a,))
    halo = halo.filter(ImageFilter.GaussianBlur(26 * S))
    im = Image.alpha_composite(im, halo)
    d = ImageDraw.Draw(im, "RGBA")

    for ang, ln in ((150, 258), (180, 282), (210, 258)):
        a = math.radians(ang)
        ux, uy = math.cos(a), math.sin(a)
        px, py = -uy, ux
        near, far = R + 34 * S, ln * S
        quad = [(cx + ux * near + px * 9 * S, cy + uy * near + py * 9 * S),
                (cx + ux * near - px * 9 * S, cy + uy * near - py * 9 * S),
                (cx + ux * far - px * 23 * S, cy + uy * far - py * 23 * S),
                (cx + ux * far + px * 23 * S, cy + uy * far + py * 23 * S)]
        d.polygon(quad, fill=BLUE + (255,))

    poly = star_poly(R, 0.46, -90, 4, 60)
    d.polygon([(cx + x, cy + y) for x, y in poly], fill=BLUE + (255,))

    _save(im, "illo_cover.png", w, h)


def illo_split():
    """四个割裂的客户端窗口。"""
    w, h = 430, 330
    im, d = _canvas(w, h)
    S = SS
    CW, CH = 152, 96
    cards = [((22, 30), -6, "grid"), ((226, 22), 5, "term"),
             ((62, 178), 5, "key"), ((250, 172), -5, "box")]

    for (ox, oy), rot, g in cards:
        card = Image.new("RGBA", ((CW + 24) * S, (CH + 24) * S), (0, 0, 0, 0))
        cd = ImageDraw.Draw(card, "RGBA")
        x0, y0 = 12 * S, 12 * S
        x1, y1 = (12 + CW) * S, (12 + CH) * S
        cd.rounded_rectangle([x0, y0, x1, y1], radius=8 * S,
                             fill=WHITE + (255,), outline=(160, 192, 234, 255), width=1 * S)
        cd.rectangle([x0, y0, x1, y0 + 20 * S], fill=BLUE_XL + (255,))
        for i, c in enumerate(((226, 100, 84), (226, 180, 84), (96, 200, 150))):
            cd.ellipse([(x0 + 8 + i * 13) * S, (y0 + 7) * S,
                        (x0 + 14 + i * 13) * S, (y0 + 13) * S], fill=c + (255,))

        gx, gy = x0 + CW * S / 2, y0 + 20 * S + (CH - 20) * S / 2
        if g == "grid":
            cd.ellipse([gx - 30 * S, gy - 26 * S, gx + 30 * S, gy + 26 * S],
                       fill=BLUE_XL + (255,))
            for i in range(5):
                cd.line([(gx - 24 * S, gy - 18 * S + i * 9 * S), (gx + 24 * S, gy - 18 * S + i * 9 * S)],
                        fill=BLUE + (170,), width=1 * S)
            for i in range(5):
                cd.line([(gx - 24 * S + i * 12 * S, gy - 18 * S), (gx - 24 * S + i * 12 * S, gy + 18 * S)],
                        fill=BLUE_M + (140,), width=1 * S)
        elif g == "term":
            cd.line([(gx - 20 * S, gy - 14 * S), (gx - 4 * S, gy), (gx - 20 * S, gy + 14 * S)],
                    fill=INK + (255,), width=2 * S)
            cd.line([(gx + 4 * S, gy + 14 * S), (gx + 22 * S, gy + 14 * S)],
                    fill=MUTE + (255,), width=2 * S)
        elif g == "key":
            cd.ellipse([gx - 20 * S, gy - 22 * S, gx + 4 * S, gy + 2 * S], outline=TEAL + (255,), width=2 * S)
            cd.line([(gx - 8 * S, gy + 2 * S), (gx - 8 * S, gy + 24 * S)], fill=TEAL + (255,), width=2 * S)
            cd.line([(gx - 8 * S, gy + 14 * S), (gx + 8 * S, gy + 14 * S)], fill=TEAL + (255,), width=2 * S)
            cd.line([(gx - 8 * S, gy + 24 * S), (gx + 4 * S, gy + 24 * S)], fill=TEAL + (255,), width=2 * S)
        else:
            cd.polygon([(gx - 24 * S, gy - 6 * S), (gx - 20 * S, gy - 20 * S),
                        (gx + 20 * S, gy - 20 * S), (gx + 24 * S, gy - 6 * S)],
                       outline=BLUE + (255,), width=1 * S)
            cd.line([(gx - 24 * S, gy - 6 * S), (gx + 24 * S, gy - 6 * S)], fill=BLUE + (255,), width=2 * S)
            for i in range(3):
                cd.line([(gx - 18 * S, gy + i * 8 * S), (gx + 18 * S, gy + i * 8 * S)],
                        fill=MUTE + (200,), width=1 * S)

        card = card.rotate(rot, expand=True, resample=Image.BICUBIC,
                           fillcolor=WHITE + (0,))
        im.alpha_composite(card, (ox * S, oy * S))

    # 断裂的连接线
    for (x1, y1, x2, y2) in ((196, 84, 240, 84), (196, 232, 240, 232)):
        d.line([(x1 * S, y1 * S), (x2 * S, y2 * S)], fill=ORANGE + (150,), width=1 * S)
        mx, my = (x1 + x2) / 2 * S, (y1 + y2) / 2 * S
        d.line([(mx - 5 * S, my - 5 * S), (mx + 5 * S, my + 5 * S)], fill=ORANGE + (230,), width=2 * S)
        d.line([(mx + 5 * S, my - 5 * S), (mx - 5 * S, my + 5 * S)], fill=ORANGE + (230,), width=2 * S)

    _save(im, "illo_split.png", w, h)


def illo_local():
    """本机 = 唯一出口。"""
    w, h = 360, 300
    im, d = _canvas(w, h)
    S = SS
    x0, y0, x1, y1 = 52 * S, 66 * S, 272 * S, 214 * S
    d.rounded_rectangle([x0, y0, x1, y1], radius=9 * S, fill=(246, 250, 255, 255),
                        outline=BLUE_M + (255,), width=2 * S)
    d.line([(84 * S, y1 + 16 * S), (240 * S, y1 + 16 * S)], fill=MUTE + (255,), width=2 * S)
    d.line([(130 * S, y1), (130 * S, y1 + 16 * S)], fill=MUTE + (255,), width=1 * S)
    d.line([(194 * S, y1), (194 * S, y1 + 16 * S)], fill=MUTE + (255,), width=1 * S)

    sx, sy = 162 * S, 138 * S
    d.polygon([(sx, sy - 54 * S), (sx + 40 * S, sy - 36 * S), (sx + 40 * S, sy + 10 * S),
               (sx, sy + 40 * S), (sx - 40 * S, sy + 10 * S), (sx - 40 * S, sy - 36 * S)],
              fill=BLUE_XL + (255,), outline=BLUE + (255,), width=2 * S)
    d.ellipse([sx - 11 * S, sy - 20 * S, sx + 11 * S, sy + 2 * S], outline=INK + (255,), width=2 * S)
    d.rectangle([sx - 4 * S, sy - 4 * S, sx + 4 * S, sy + 16 * S], fill=INK + (255,))

    for yy in (112, 158):
        d.line([(258 * S, yy * S), (222 * S, yy * S)], fill=BLUE + (200,), width=1 * S)
        d.polygon([(222 * S, yy * S), (232 * S, (yy - 4) * S), (232 * S, (yy + 4) * S)],
                  fill=BLUE + (200,))

    _save(im, "illo_local.png", w, h)


def illo_layers():
    """上下文分层：等轴堆叠的板。"""
    w, h = 420, 300
    im, d = _canvas(w, h)
    S = SS
    bw, bh, dx, dy, drop = 220 * S, 46 * S, 34 * S, 17 * S, 30 * S
    ox, oy = 74 * S, 62 * S
    for i in range(6):
        y = oy + i * drop
        accent = (i == 2)
        edge = BLUE if accent else (170, 198, 238)
        face = BLUE_L if accent else (228, 238, 255)
        d.polygon([(ox + dx, y), (ox + dx + bw / 2, y - bh / 2),
                   (ox + dx + bw, y), (ox + dx + bw / 2, y + bh / 2)],
                  fill=face + (255,), outline=edge + (255,), width=1 * S)
        d.line([(ox + dx, y), (ox + dx, y + dy)], fill=edge + (255,), width=1 * S)
        d.line([(ox + dx + bw, y), (ox + dx + bw, y + dy)], fill=edge + (255,), width=1 * S)
        d.line([(ox + dx + bw / 2, y + bh / 2), (ox + dx + bw / 2, y + bh / 2 + dy)],
               fill=edge + (255,), width=1 * S)

    d.line([(330 * S, 74 * S), (330 * S, 216 * S)], fill=TEAL + (170,), width=1 * S)
    for yy in (74, 216):
        d.line([(322 * S, yy * S), (338 * S, yy * S)], fill=TEAL + (230,), width=1 * S)

    _save(im, "illo_layers.png", w, h)


def illo_funnel():
    """检索：多文档 → 过滤 → 命中卡片（带引用）；旁路显式拒答。"""
    w, h = 430, 320
    im, d = _canvas(w, h)
    S = SS
    for i, x in enumerate((30, 76, 122, 168, 214, 260)):
        y = 10 + (i % 2) * 8
        d.rounded_rectangle([x * S, y * S, (x + 34) * S, (y + 44) * S], radius=2 * S,
                            fill=WHITE + (255,), outline=(168, 198, 238, 255), width=1 * S)
        for k in range(4):
            d.line([((x + 6) * S, (y + 10 + k * 8) * S), ((x + 28) * S, (y + 10 + k * 8) * S)],
                   fill=MUTE + (190,), width=1 * S)

    d.polygon([(54 * S, 70 * S), (306 * S, 70 * S), (216 * S, 148 * S), (146 * S, 148 * S)],
              fill=BLUE_XL + (255,), outline=BLUE_M + (255,), width=1 * S)
    d.line([(178 * S, 148 * S), (170 * S, 164 * S)], fill=BLUE_M + (255,), width=1 * S)

    hx, hy, hw, hh = 96, 166, 148, 108
    d.rounded_rectangle([hx * S, hy * S, (hx + hw) * S, (hy + hh) * S], radius=7 * S,
                        fill=WHITE + (255,), outline=BLUE + (255,), width=1 * S)
    d.line([((hx + 12) * S, (hy + 16) * S), ((hx + 92) * S, (hy + 16) * S)], fill=INK + (200,), width=2 * S)
    d.line([((hx + 12) * S, (hy + 32) * S), ((hx + 128) * S, (hy + 32) * S)], fill=DIM + (120,), width=1 * S)
    d.line([((hx + 12) * S, (hy + 46) * S), ((hx + 112) * S, (hy + 46) * S)], fill=DIM + (120,), width=1 * S)
    d.line([((hx + 12) * S, (hy + 60) * S), ((hx + 136) * S, (hy + 60) * S)], fill=DIM + (120,), width=1 * S)
    d.rectangle([(hx + 12) * S, (hy + 78) * S, (hx + 118) * S, (hy + 94) * S], fill=BLUE_XL + (255,))
    d.line([((hx + 12) * S, (hy + 86) * S), ((hx + 66) * S, (hy + 86) * S)], fill=BLUE + (255,), width=1 * S)

    d.line([((hx + hw) * S, (hy + 20) * S), (286 * S, (hy + 20) * S)], fill=ORANGE + (200,), width=1 * S)
    d.polygon([(286 * S, (hy + 20) * S), (278 * S, (hy + 16) * S), (278 * S, (hy + 24) * S)],
              fill=ORANGE + (230,))
    d.rounded_rectangle([288 * S, (hy - 4) * S, 404 * S, (hy + 74) * S], radius=7 * S,
                        fill=(255, 247, 238, 255), outline=ORANGE + (230,), width=1 * S)
    ax, ay = 300, hy + 6
    d.line([(ax * S, ay * S), ((ax + 14) * S, (ay + 14) * S)], fill=ORANGE + (255,), width=2 * S)
    d.line([((ax + 14) * S, ay * S), (ax * S, (ay + 14) * S)], fill=ORANGE + (255,), width=2 * S)
    d.line([(324 * S, (hy + 24) * S), (392 * S, (hy + 24) * S)], fill=(170, 140, 110, 190), width=1 * S)
    d.line([(324 * S, (hy + 38) * S), (378 * S, (hy + 38) * S)], fill=(170, 140, 110, 190), width=1 * S)
    d.line([(300 * S, (hy + 56) * S), (392 * S, (hy + 56) * S)], fill=ORANGE + (230,), width=1 * S)

    _save(im, "illo_funnel.png", w, h)


def illo_gate():
    """四层收紧：同心环 + 中心钥匙孔 + 60s 计时弧。"""
    w, h = 340, 320
    im, d = _canvas(w, h)
    S = SS
    cx, cy = 158 * S, 156 * S
    for i, r in enumerate((128, 100, 74)):
        d.ellipse([cx - r * S, cy - r * S, cx + r * S, cy + r * S],
                  outline=BLUE + (90 + i * 40,), width=2 * S)
    d.ellipse([cx - 46 * S, cy - 46 * S, cx + 46 * S, cy + 46 * S],
              fill=BLUE + (255,), outline=BLUE + (255,), width=2 * S)
    d.ellipse([cx - 10 * S, cy - 24 * S, cx + 10 * S, cy - 4 * S], outline=WHITE + (255,), width=2 * S)
    d.polygon([(cx - 5 * S, cy - 6 * S), (cx + 5 * S, cy - 6 * S),
               (cx + 9 * S, cy + 18 * S), (cx - 9 * S, cy + 18 * S)], fill=WHITE + (255,))

    d.arc([cx - 128 * S - 6 * S, cy - 128 * S - 6 * S, cx + 134 * S, cy + 134 * S],
          start=196, end=320, fill=TEAL + (245,), width=3 * S)
    for ang in (200, 258, 316):
        a = math.radians(ang)
        px = cx + 130 * S * math.cos(a)
        py = cy + 130 * S * math.sin(a)
        d.ellipse([px - 4 * S, py - 4 * S, px + 4 * S, py + 4 * S], fill=TEAL + (245,))

    _save(im, "illo_gate.png", w, h)


def illo_docs():
    """规格与测试：成叠文档 + 通过勾。"""
    w, h = 300, 220
    im, d = _canvas(w, h)
    S = SS
    for i in range(4):
        x, y = (34 + i * 8) * S, (100 - i * 12) * S
        d.rounded_rectangle([x, y, x + 150 * S, y + 96 * S], radius=4 * S,
                            fill=(244, 249, 255, 255), outline=(190, 212, 242, 255), width=1 * S)
        for k in range(3):
            d.line([(x + 16 * S, y + 22 * S + k * 13 * S), (x + 130 * S, y + 22 * S + k * 13 * S)],
                   fill=MUTE + (170,), width=1 * S)
    x, y = 84 * S, 44 * S
    d.rounded_rectangle([x, y, x + 150 * S, y + 96 * S], radius=4 * S,
                        fill=WHITE + (255,), outline=BLUE + (255,), width=1 * S)
    d.line([(x + 34 * S, y + 58 * S), (x + 50 * S, y + 74 * S), (x + 92 * S, y + 34 * S)],
           fill=TEAL + (255,), width=3 * S)

    _save(im, "illo_docs.png", w, h)


def illo_ui():
    """产品主界面示意：连接树 + 工作区 + AI 面板。"""
    w, h = 470, 390
    im, d = _canvas(w, h)
    S = SS
    # 外壳
    d.rounded_rectangle([8 * S, 12 * S, 462 * S, 378 * S], radius=10 * S,
                        fill=WHITE + (255,), outline=(170, 200, 240, 255), width=2 * S)
    # 标题栏
    d.rounded_rectangle([8 * S, 12 * S, 462 * S, 46 * S], radius=10 * S, fill=(246, 250, 255, 255))
    d.line([(8 * S, 46 * S), (462 * S, 46 * S)], fill=(206, 224, 246, 255), width=1 * S)
    for i, c in enumerate(((226, 100, 84), (226, 180, 84), (96, 200, 150))):
        d.ellipse([(22 + i * 14) * S, 25 * S, (30 + i * 14) * S, 33 * S], fill=c + (255,))
    d.rounded_rectangle([78 * S, 24 * S, 250 * S, 36 * S], radius=6 * S,
                        fill=WHITE + (255,), outline=(214, 228, 246, 255), width=1 * S)
    d.line([(86 * S, 30 * S), (160 * S, 30 * S)], fill=(170, 186, 206, 255), width=1 * S)

    # 左侧连接树
    d.rectangle([8 * S, 47 * S, 128 * S, 378 * S], fill=(250, 252, 255, 255))
    d.line([(128 * S, 47 * S), (128 * S, 378 * S)], fill=(214, 228, 246, 255), width=1 * S)
    d.line([(20 * S, 62 * S), (70 * S, 62 * S)], fill=BLUE + (255,), width=2 * S)
    rows = [(20, 84, 0), (32, 106, 1), (32, 126, 1), (20, 150, 0), (32, 172, 1), (20, 196, 0), (32, 218, 1)]
    for (x, y, lv) in rows:
        c = BLUE if lv == 0 else TEAL
        d.ellipse([x * S, (y + 3) * S, (x + 7) * S, (y + 10) * S], fill=c + (255,))
        d.line([((x + 12) * S, (y + 6) * S), ((x + 12 + (66 if lv == 0 else 48)) * S, (y + 6) * S)],
               fill=(120, 140, 164, 255), width=1 * S)
    # 状态点
    for y in (84, 150, 196):
        d.ellipse([108 * S, (y + 3) * S, 113 * S, (y + 8) * S], fill=TEAL + (255,))

    # 中间工作区：标签页
    for i, x in enumerate((142, 196, 250)):
        d.rounded_rectangle([x * S, 54 * S, (x + 46) * S, 70 * S], radius=4 * S,
                            fill=BLUE_XL + (255,) if i == 0 else WHITE + (255,),
                            outline=(206, 224, 246, 255), width=1 * S)
    d.line([(142 * S, 70 * S), (330 * S, 70 * S)], fill=(206, 224, 246, 255), width=1 * S)

    # 代码块
    d.rounded_rectangle([142 * S, 82 * S, 330 * S, 152 * S], radius=5 * S,
                        fill=(248, 251, 255, 255), outline=(216, 230, 248, 255), width=1 * S)
    d.line([(152 * S, 94 * S), (152 * S, 140 * S)], fill=BLUE_L + (255,), width=1 * S)
    for i, wd in enumerate((120, 96, 140, 74)):
        d.line([(160 * S, (96 + i * 12) * S), ((160 + wd) * S, (96 + i * 12) * S)],
               fill=(110, 132, 158, 255) if i % 2 == 0 else (150, 170, 192, 255), width=1 * S)

    # 图表
    d.rounded_rectangle([142 * S, 162 * S, 330 * S, 244 * S], radius=5 * S,
                        fill=WHITE + (255,), outline=(216, 230, 248, 255), width=1 * S)
    base = 236
    for i, hgt in enumerate((40, 58, 30, 48, 66, 36)):
        x = 156 + i * 28
        d.rectangle([x * S, (base - hgt) * S, (x + 16) * S, base * S], fill=BLUE_XL + (255,))
        d.rectangle([x * S, (base - hgt) * S, (x + 16) * S, (base - hgt + 4) * S], fill=BLUE + (255,))

    # 结果表
    d.rounded_rectangle([142 * S, 254 * S, 330 * S, 318 * S], radius=5 * S,
                        fill=WHITE + (255,), outline=(216, 230, 248, 255), width=1 * S)
    for i in range(3):
        d.line([(152 * S, (266 + i * 16) * S), ((320 - i * 12) * S, (266 + i * 16) * S)],
               fill=(170, 188, 208, 255), width=1 * S)

    # 右侧 AI 面板
    d.rectangle([332 * S, 47 * S, 462 * S, 378 * S], fill=(249, 251, 255, 255))
    d.line([(332 * S, 47 * S), (332 * S, 378 * S)], fill=(214, 228, 246, 255), width=1 * S)
    d.ellipse([344 * S, 56 * S, 356 * S, 68 * S], fill=BLUE + (255,))
    d.line([(362 * S, 62 * S), (404 * S, 62 * S)], fill=(120, 140, 164, 255), width=1 * S)

    # 对话气泡
    d.rounded_rectangle([344 * S, 80 * S, 446 * S, 108 * S], radius=6 * S,
                        fill=BLUE + (255,), outline=None, width=0)
    d.line([(354 * S, 90 * S), (432 * S, 90 * S)], fill=WHITE + (220,), width=1 * S)
    d.line([(354 * S, 99 * S), (410 * S, 99 * S)], fill=WHITE + (180,), width=1 * S)

    d.rounded_rectangle([344 * S, 118 * S, 446 * S, 190 * S], radius=6 * S,
                        fill=WHITE + (255,), outline=(206, 224, 246, 255), width=1 * S)
    for i, wd in enumerate((88, 74, 92, 60, 80)):
        d.line([(354 * S, (130 + i * 12) * S), ((354 + wd) * S, (130 + i * 12) * S)],
               fill=(160, 178, 198, 255), width=1 * S)
    # 工具调用小卡
    d.rounded_rectangle([344 * S, 198 * S, 446 * S, 226 * S], radius=5 * S,
                        fill=BLUE_XL + (255,), outline=BLUE_L + (255,), width=1 * S)
    d.rectangle([352 * S, 205 * S, 358 * S, 219 * S], fill=BLUE + (255,))
    d.line([(364 * S, 208 * S), (432 * S, 208 * S)], fill=(110, 132, 158, 255), width=1 * S)
    d.line([(364 * S, 216 * S), (410 * S, 216 * S)], fill=(150, 170, 192, 255), width=1 * S)

    d.rounded_rectangle([344 * S, 234 * S, 446 * S, 258 * S], radius=5 * S,
                        fill=WHITE + (255,), outline=(206, 224, 246, 255), width=1 * S)

    # 输入框
    d.rounded_rectangle([344 * S, 344 * S, 446 * S, 370 * S], radius=6 * S,
                        fill=WHITE + (255,), outline=(206, 224, 246, 255), width=1 * S)
    d.line([(354 * S, 357 * S), (416 * S, 357 * S)], fill=(186, 202, 220, 255), width=1 * S)
    d.ellipse([426 * S, 351 * S, 440 * S, 365 * S], fill=BLUE + (255,))

    # 按圆角外壳裁掉溢出的面板
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([8 * S, 12 * S, 462 * S, 378 * S],
                                           radius=10 * S, fill=255)
    im.putalpha(Image.composite(im.split()[3], Image.new("L", im.size, 0), mask))

    # 面板底色盖住了外框，最后补一次轮廓
    ImageDraw.Draw(im).rounded_rectangle([8 * S, 12 * S, 462 * S, 378 * S], radius=10 * S,
                                        outline=(164, 196, 238, 255), width=2 * S)

    _save(im, "illo_ui.png", w, h)


def icons():
    """功能地图用的四个小图标。"""
    size = 96
    for name in ("db", "term", "pulse", "star"):
        im = Image.new("RGBA", (size * 2, size * 2), (0, 0, 0, 0))
        d = ImageDraw.Draw(im, "RGBA")
        c = BLUE
        S = 2
        if name == "db":
            d.ellipse([26 * S, 16 * S, 70 * S, 38 * S], outline=c + (255,), width=2 * S)
            d.arc([26 * S, 32 * S, 70 * S, 62 * S], 0, 180, fill=c + (255,), width=2 * S)
            d.arc([26 * S, 58 * S, 70 * S, 88 * S], 0, 180, fill=c + (255,), width=2 * S)
            d.line([(26 * S, 27 * S), (26 * S, 73 * S)], fill=c + (255,), width=2 * S)
            d.line([(70 * S, 27 * S), (70 * S, 73 * S)], fill=c + (255,), width=2 * S)
        elif name == "term":
            d.rounded_rectangle([18 * S, 20 * S, 78 * S, 76 * S], radius=6 * S,
                                outline=c + (255,), width=2 * S)
            d.line([(32 * S, 36 * S), (44 * S, 48 * S), (32 * S, 60 * S)], fill=c + (255,), width=2 * S)
            d.line([(50 * S, 62 * S), (64 * S, 62 * S)], fill=TEAL + (255,), width=2 * S)
        elif name == "pulse":
            d.rounded_rectangle([14 * S, 28 * S, 82 * S, 68 * S], radius=8 * S,
                                outline=c + (255,), width=2 * S)
            d.line([(24 * S, 48 * S), (34 * S, 48 * S), (40 * S, 36 * S),
                    (48 * S, 60 * S), (54 * S, 44 * S), (72 * S, 44 * S)],
                   fill=c + (255,), width=2 * S)
        else:
            poly = star_poly(30 * S, 0.46, -90, 4, 40)
            d.polygon([(48 * S + x, 48 * S + y) for x, y in poly], fill=BLUE + (255,))
        im.resize((size, size), Image.LANCZOS).save(os.path.join(ASSETS, f"icon_{name}.png"))


def build_all():
    ensure_dir()
    make_bg()
    make_bg_cover()
    make_logo_lockups()
    illo_cover()
    illo_split()
    illo_local()
    illo_layers()
    illo_funnel()
    illo_gate()
    illo_docs()
    illo_ui()
    icons()
    print("assets ok ->", ASSETS)


if __name__ == "__main__":
    build_all()
