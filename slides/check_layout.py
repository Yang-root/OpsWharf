# -*- coding: utf-8 -*-
"""版式自检：越界、文字竖向溢出、单行过宽。"""
import os

from PIL import ImageFont

import deck_spec as D

F = {}


def font(name, size, bold):
    path = r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc"
    if (name or "") == "Consolas":
        path = r"C:\Windows\Fonts\consolab.ttf" if bold else r"C:\Windows\Fonts\consola.ttf"
    if path not in F:
        F[path] = ImageFont.truetype(path, int(size * 3))
        F[path + "|s"] = size * 3
    return F[path], size * 3


def wrapped(s, ft, scale, maxw):
    n = 0
    for para in s.split("\n"):
        if not para:
            n += 1
            continue
        cur = ""
        for ch in para:
            if ft.getlength(cur + ch) <= maxw * scale:
                cur += ch
            else:
                n += 1
                cur = ch
        n += 1
    return n


issues = []
for name, ops in D.build_ops():
    for o in ops:
        if o["t"] == "pic":
            if o["x"] + o["w"] > D.W + 0.5 or o["y"] + o["h"] > D.H + 0.5:
                issues.append(f"[{name}] 图片越界 {o['name']} {o}")
        if o["t"] == "rect":
            if o["x"] + o["w"] > D.W + 0.5 or o["y"] + o["h"] > D.H + 0.5:
                issues.append(f"[{name}] 矩形越界 {o}")
        if o["t"] == "text":
            if o["x"] + o["w"] > D.W + 0.5 or o["y"] + o["h"] > D.H + 0.5:
                issues.append(f"[{name}] 文本越界 x={o['x']} y={o['y']} w={o['w']} h={o['h']} :: {o['s'][:18]}")
            ft, scale = font(o.get("font"), o["size"], o["bold"])
            lines = wrapped(o["s"], ft, scale, o["w"])
            lh = o["size"] * o.get("line", 1.35) * 1.2
            h = (lines - 1) * lh + o["size"] * 1.2
            if h > o["h"] + 3:
                issues.append(
                    f"[{name}] 竖向溢出 {lines} 行 ≈{h:.0f} > 框高 {o['h']} :: {o['s'][:22]}")

print("\n".join(issues) if issues else "自检通过：无越界、无竖向溢出")
print("共检查页面", len(D.build_ops()))
