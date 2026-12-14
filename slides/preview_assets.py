# -*- coding: utf-8 -*-
"""把素材铺到深色底上预览，便于肉眼检查。"""
import os

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
A = os.path.join(HERE, "assets")

names = ["illo_cover.png", "illo_split.png", "illo_local.png", "illo_layers.png",
         "illo_funnel.png", "illo_gate.png", "illo_docs.png",
         "logo_lockup.png", "logo_big.png"]

cols = 3
cell_w, cell_h = 460, 420
rows = (len(names) + cols - 1) // cols
sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (17, 23, 30))
d = ImageDraw.Draw(sheet)
f = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 15)

for i, n in enumerate(names):
    p = os.path.join(A, n)
    im = Image.open(p).convert("RGBA")
    cx = (i % cols) * cell_w
    cy = (i // cols) * cell_h
    d.rectangle([cx + 4, cy + 4, cx + cell_w - 4, cy + cell_h - 4], outline=(50, 60, 72))
    d.text((cx + 16, cy + 12), n, font=f, fill=(120, 140, 160))
    fit = min((cell_w - 60) / im.width, (cell_h - 90) / im.height, 1.4)
    im = im.resize((int(im.width * fit), int(im.height * fit)), Image.LANCZOS)
    sheet.paste(im, (cx + (cell_w - im.width) // 2, cy + 50 + (cell_h - 90 - im.height) // 2), im)

sheet.save(os.path.join(HERE, "preview_assets.png"))
print("ok")
