# -*- coding: utf-8 -*-
"""对比几种小尺寸标识变体，挑一个适合放在页眉的。"""
import os

from PIL import Image, ImageDraw, ImageFont

import assets_build as A

HERE = os.path.dirname(os.path.abspath(__file__))
variants = [
    ("J 中杆", dict(Rr=160, gap_r=28, wr=66, Lr=600)),
    ("J' 轴向", dict(Rr=160, gap_r=28, wr=66, Lr=600, corner=False)),
    ("I' 短杆轴向", dict(Rr=170, gap_r=30, wr=70, Lr=560, corner=False)),
    ("K' 更短", dict(Rr=190, gap_r=26, wr=74, Lr=520, corner=False)),
    ("L' 均衡", dict(Rr=150, gap_r=34, wr=64, Lr=620, corner=False)),
]

sheet = Image.new("RGB", (1000, 420), (17, 23, 30))
d = ImageDraw.Draw(sheet)
f = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 16)

for i, (name, kw) in enumerate(variants):
    x = 40 + i * 190
    for j, sz in enumerate((96, 48)):
        m = A.make_mark(sz * 2, A.WHITE, 255, **kw).resize((sz, sz), Image.LANCZOS)
        sheet.paste(m, (x, 40 + j * 120), m)
    d.text((x, 12), name, font=f, fill=(150, 170, 190))
    # 锁排版
    h = 40
    mk = int(h * 0.72)
    m2 = A.make_mark(mk * 2, A.WHITE, 255, **kw).resize((mk, mk), Image.LANCZOS)
    sheet.paste(m2, (x, 300), m2)
    d.text((x + mk + 8, 316), "OpsWharf", font=ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", 18),
           fill=A.WHITE)

sheet.save(os.path.join(HERE, "preview_mark_variants.png"))
print("ok")
