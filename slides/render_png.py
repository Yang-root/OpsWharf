# -*- coding: utf-8 -*-
"""用 PIL 把 deck_spec 的绘图指令渲染成预览图（只为校版式，不是最终产物）。"""
import os

from PIL import Image, ImageDraw, ImageFont

import deck_spec as D

HERE = os.path.dirname(os.path.abspath(__file__))
A = D.ASSETS
SS = 2

_font_cache = {}


def F(name, size, bold=False):
    path = r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc"
    if name == "Consolas":
        path = r"C:\Windows\Fonts\consolab.ttf" if bold else r"C:\Windows\Fonts\consola.ttf"
    key = (path, size)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(path, max(6, int(size * SS)))
    return _font_cache[key]


def wrap(s, font, maxw):
    out = []
    for para in s.split("\n"):
        if not para:
            out.append("")
            continue
        cur = ""
        for ch in para:
            if font.getlength(cur + ch) <= maxw:
                cur += ch
            else:
                out.append(cur)
                cur = ch
        out.append(cur)
    return out


def render(ops, out_path):
    im = Image.new("RGB", (D.W * SS, D.H * SS), (255, 255, 255))
    d = ImageDraw.Draw(im, "RGBA")

    for o in ops:
        t = o["t"]
        if t == "pic":
            p = os.path.join(A, o["name"])
            if not os.path.exists(p):
                continue
            img = Image.open(p).convert("RGBA")
            img = img.resize((max(1, int(o["w"] * SS)), max(1, int(o["h"] * SS))), Image.LANCZOS)
            im.paste(img, (int(o["x"] * SS), int(o["y"] * SS)), img)
        elif t == "rect":
            box = [o["x"] * SS, o["y"] * SS, (o["x"] + o["w"]) * SS, (o["y"] + o["h"]) * SS]
            r = o.get("r", 0) * SS
            if r:
                d.rounded_rectangle(box, radius=r, fill=o["fill"], outline=o["line"],
                                    width=max(1, int(o.get("lw", 0.75) * SS)))
            else:
                d.rectangle(box, fill=o["fill"], outline=o["line"],
                            width=max(1, int(o.get("lw", 0.75) * SS)))
        elif t == "oval":
            box = [o["x"] * SS, o["y"] * SS, (o["x"] + o["w"]) * SS, (o["y"] + o["h"]) * SS]
            d.ellipse(box, fill=o["fill"], outline=o["line"])
        elif t == "hline":
            d.line([o["x"] * SS, o["y"] * SS, (o["x"] + o["w"]) * SS, o["y"] * SS],
                   fill=o["color"], width=max(1, int(o["lw"] * SS)))
        elif t == "arrow":
            th, wd = o.get("th", 6) / 2, o["w"]
            y = o["y"] * SS
            d.line([o["x"] * SS, y, (o["x"] + wd - 1) * SS, y], fill=o["color"],
                   width=max(1, int(th * 1.1 * SS)))
            d.polygon([((o["x"] + wd) * SS, y), ((o["x"] + wd - 5) * SS, y - th * SS),
                       ((o["x"] + wd - 5) * SS, y + th * SS)], fill=o["color"])
        elif t == "vline":
            d.line([o["x"] * SS, o["y"] * SS, o["x"] * SS, (o["y"] + o["h"]) * SS],
                   fill=o["color"], width=max(1, int(o["lw"] * SS)))
        elif t == "varrow":
            th, hh = o.get("th", 10), o["h"]
            x = o["x"] * SS
            d.line([x, o["y"] * SS, x, (o["y"] + hh - th * 0.9) * SS], fill=o["color"],
                   width=max(1, int(th * 0.32 * SS)))
            d.polygon([(x, (o["y"] + hh) * SS), (x - th * 0.55 * SS, (o["y"] + hh - th * 1.5) * SS),
                       (x + th * 0.55 * SS, (o["y"] + hh - th * 1.5) * SS)], fill=o["color"])
        elif t == "text":
            f = F(o.get("font") or "微软雅黑", o["size"], o["bold"])
            lines = wrap(o["s"], f, o["w"] * SS)
            lh = o["size"] * o.get("line", 1.35) * 1.17 * SS
            total = lh * len(lines)
            if o.get("anchor") == 1:
                ty = o["y"] * SS + (o["h"] * SS - total) / 2
            else:
                ty = o["y"] * SS
            for ln in lines:
                tw = f.getlength(ln)
                if o.get("align") == 1:
                    tx = o["x"] * SS + (o["w"] * SS - tw) / 2
                elif o.get("align") == 2:
                    tx = o["x"] * SS + (o["w"] * SS - tw)
                else:
                    tx = o["x"] * SS
                d.text((tx, ty), ln, font=f, fill=o["color"])
                ty += lh

    im.resize((D.W, D.H), Image.LANCZOS).save(out_path)


def main():
    pages = D.build_ops()
    outdir = os.path.join(HERE, "preview")
    os.makedirs(outdir, exist_ok=True)
    for i, (name, ops) in enumerate(pages, 1):
        p = os.path.join(outdir, f"{i:02d}-{name}.png")
        render(ops, p)
        print("preview", p)


if __name__ == "__main__":
    main()
