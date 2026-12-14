# -*- coding: utf-8 -*-
"""把 deck_spec 的绘图指令渲染成 PPTX。"""
import os

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Pt

import deck_spec as D

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "OpsWharf-项目展示.pptx")
BG_MIX = (255, 255, 255)


def _c(t):
    """把 (r,g,b[,a]) 合成为实色（叠在深底上）。"""
    if len(t) >= 4 and t[3] < 255:
        a = t[3] / 255.0
        return RGBColor(*[int(c * a + b * (1 - a)) for c, b in zip(t[:3], BG_MIX)])
    return RGBColor(t[0], t[1], t[2])


def _noline(shape):
    shape.line.fill.background()


def add_rect(sl, o):
    shp = sl.shapes.add_shape(
        MSO_SHAPE.ROUNDED_RECTANGLE if o.get("r") else MSO_SHAPE.RECTANGLE,
        Pt(o["x"]), Pt(o["y"]), Pt(max(o["w"], 1)), Pt(max(o["h"], 1)))
    if o.get("r"):
        # 圆角半径换算成 adjustment（相对短边）
        try:
            shp.adjustments[0] = min(0.5, o["r"] * 1.0 / max(1, min(o["w"], o["h"])))
        except Exception:
            pass
    if o.get("fill"):
        shp.fill.solid()
        shp.fill.fore_color.rgb = _c(o["fill"])
    else:
        shp.fill.background()
    if o.get("line"):
        shp.line.color.rgb = _c(o["line"])
        shp.line.width = Pt(o.get("lw", 0.75))
    else:
        _noline(shp)
    shp.shadow.inherit = False
    return shp


def add_text(sl, o):
    tb = sl.shapes.add_textbox(Pt(o["x"]), Pt(o["y"]), Pt(o["w"]), Pt(max(o["h"], 10)))
    tf = tb.text_frame
    tf.word_wrap = not o.get("nowrap")
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE if o.get("anchor") == 1 else MSO_ANCHOR.TOP
    tf.auto_size = None

    lines = o["s"].split("\n")
    for i, ln in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = {0: PP_ALIGN.LEFT, 1: PP_ALIGN.CENTER, 2: PP_ALIGN.RIGHT}.get(
            o.get("align", 0), PP_ALIGN.LEFT)
        p.line_spacing = o.get("line", 1.35)
        r = p.add_run()
        r.text = ln
        f = r.font
        f.size = Pt(o["size"])
        f.bold = bool(o.get("bold"))
        f.color.rgb = _c(o["color"])
        name = o.get("font") or D.FONT
        f.name = name
        rPr = r._r.get_or_add_rPr()
        ea = rPr.find(qn("a:ea"))
        if ea is None:
            ea = rPr.makeelement(qn("a:ea"), {})
            rPr.append(ea)
        ea.set("typeface", name)
        if o.get("spc"):
            rPr.set("spc", str(int(o["spc"] * 100)))
    return tb


def add_pic(sl, o):
    p = os.path.join(D.ASSETS, o["name"])
    if not os.path.exists(p):
        print("missing asset", p)
        return None
    return sl.shapes.add_picture(p, Pt(o["x"]), Pt(o["y"]), Pt(o["w"]), Pt(o["h"]))


def add_oval(sl, o):
    shp = sl.shapes.add_shape(MSO_SHAPE.OVAL, Pt(o["x"]), Pt(o["y"]), Pt(o["w"]), Pt(o["h"]))
    if o.get("fill"):
        shp.fill.solid()
        shp.fill.fore_color.rgb = _c(o["fill"])
    else:
        shp.fill.background()
    if o.get("line"):
        shp.line.color.rgb = _c(o["line"])
        shp.line.width = Pt(o.get("lw", 0.75))
    else:
        _noline(shp)
    shp.shadow.inherit = False


def add_hline(sl, o):
    add_rect(sl, dict(t="rect", x=o["x"], y=o["y"], w=o["w"], h=max(0.75, o["lw"]),
                      fill=o["color"], line=None, r=0, lw=0))


def add_arrow(sl, o):
    shp = sl.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Pt(o["x"]), Pt(o["y"] - o["th"] / 2 - 0.5),
                              Pt(o["w"]), Pt(o["th"] + 1))
    shp.fill.solid()
    shp.fill.fore_color.rgb = _c(o["color"])
    _noline(shp)
    shp.shadow.inherit = False


def add_varrow(sl, o):
    th, hh = o.get("th", 10), o["h"]
    shp = sl.shapes.add_shape(MSO_SHAPE.DOWN_ARROW, Pt(o["x"] - th / 2), Pt(o["y"]),
                              Pt(th), Pt(hh))
    shp.fill.solid()
    shp.fill.fore_color.rgb = _c(o["color"])
    _noline(shp)
    shp.shadow.inherit = False


DISPATCH = {"rect": add_rect, "text": add_text, "pic": add_pic,
            "oval": add_oval, "hline": add_hline, "arrow": add_arrow,
            "varrow": add_varrow}


def main():
    prs = Presentation()
    prs.slide_width = Pt(D.W)
    prs.slide_height = Pt(D.H)
    blank = prs.slide_layouts[6]

    for name, ops in D.build_ops():
        sl = prs.slides.add_slide(blank)
        for o in ops:
            fn = DISPATCH.get(o["t"])
            if fn:
                fn(sl, o)
        note = D.NOTES.get(name)
        if note:
            sl.notes_slide.notes_text_frame.text = note

    prs.save(OUT)
    print("saved", OUT, "slides", len(prs.slides))


if __name__ == "__main__":
    main()
