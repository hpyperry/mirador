#!/usr/bin/env python3
"""生成 shots/empty-icon-centering.png：把“现状 6px 偏移”与“原型 A 0px”并排标注。
用法：在仓库根目录 `python3 docs/research/4.2.0-prototypes/tools/make-icon-centering.py`
依赖 Pillow；输入是 shots/before-empty-1440.png 与 shots/empty-1440-A-deep.png。"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "shots"
FONT_CJK = "/System/Library/Fonts/STHeiti Medium.ttc"
FONT_MONO = "/System/Library/Fonts/SFNSMono.ttf"
FONT_MONO_FALLBACK = "/System/Library/Fonts/Menlo.ttc"

def font(path, size, fallback=None):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        try:
            return ImageFont.truetype(fallback or FONT_CJK, size)
        except Exception:
            return ImageFont.load_default()

# 现状：main 51f20a7 空目录页量测（CDP getBoundingClientRect）：
#   圆底 x=684..756, y=164..236 -> 中心 (720, 200)
#   图标 x=702..738, y=176..212 -> 中心 (720, 194)  -> 偏上 6px
# 原型 A（empty-1440-A-deep.png）：
#   圆底 x=684..756, y=378..450 -> 中心 (720, 414)
#   图标 x=702..738, y=396..432 -> 中心 (720, 414)  -> 0px
CASES = [
    {
        "file": "before-empty-1440.png",
        "label": "现状 · main 51f20a7",
        "sub": "圆底 72×72 · 图标 36×36 · 图标中心比圆心高 6.0px",
        "crop": (600, 135, 840, 240),
        "circle": (720, 200),
        "icon": (720, 194),
        "verdict": "−6.0px（偏上）",
        "bad": True,
    },
    {
        "file": "empty-1440-A-deep.png",
        "label": "原型 A · 4.2.0 推荐方向",
        "sub": "圆底 72×72 · 图标 36×36 · 圆心 = 图标中心",
        "crop": (600, 349, 840, 454),
        "circle": (720, 414),
        "icon": (720, 414),
        "verdict": "0.0px（几何居中）",
        "bad": False,
    },
]

SCALE = 2.3
W = 1200
PAD = 28
H = 592
canvas = Image.new("RGB", (W, H), "#f6fafe")
draw = ImageDraw.Draw(canvas)

# 背景色块 / 标题
f_eyebrow = font(FONT_MONO, 13) or font(FONT_CJK, 13)
f_title = font(FONT_CJK, 30)
f_sub = font(FONT_CJK, 17)
f_label = font(FONT_CJK, 19)
f_small = font(FONT_CJK, 13)
f_verdict = font(FONT_CJK, 20)
f_mono = font(FONT_MONO, 15, FONT_MONO_FALLBACK)

draw.text((PAD + 4, 26), "MIRADOR 4.2.0 · EMPTY STATE · ICON GEOMETRY", font=font(FONT_MONO, 12), fill="#236488")
draw.text((PAD, 48), "空态图标几何居中：现状 vs 原型 A", font=f_title, fill="#181c20")
draw.text((PAD, 92), "量法：CDP getBoundingClientRect 的中心点；绿色十字 = 圆形底块中心，红色十字 = 图标外框中心。图上为 1440px 截图裁切并放大 2.3 倍。", font=f_small, fill="#41484d")

panel_w = (W - PAD * 2 - 24) // 2
panel_y = 138
panel_h = 388
for idx, case in enumerate(CASES):
    x0 = PAD + idx * (panel_w + 24)
    draw.rounded_rectangle([x0, panel_y, x0 + panel_w, panel_y + panel_h], radius=18, fill="#ffffff", outline="#c1c7ce", width=1)
    src = Image.open(SHOTS / case["file"]).convert("RGB")
    crop = src.crop(case["crop"])
    cw, ch = crop.size
    up = crop.resize((int(cw * SCALE), int(ch * SCALE)), Image.Resampling.LANCZOS)
    img_x = x0 + (panel_w - up.width) // 2
    img_y = panel_y + 52
    canvas.paste(up, (img_x, img_y))

    def pt(p):
        return (img_x + (p[0] - case["crop"][0]) * SCALE, img_y + (p[1] - case["crop"][1]) * SCALE)

    cc = pt(case["circle"])
    ic = pt(case["icon"])
    # 圆心十字（绿）
    draw.line([(cc[0] - 150, cc[1]), (cc[0] + 150, cc[1])], fill="#1f8a4c", width=1)
    draw.line([(cc[0], cc[1] - 78), (cc[0], cc[1] + 78)], fill="#1f8a4c", width=1)
    # 图标中心十字（红）
    draw.line([(ic[0] - 44, ic[1]), (ic[0] + 44, ic[1])], fill="#c03a2b", width=2)
    draw.line([(ic[0], ic[1] - 32), (ic[0], ic[1] + 32)], fill="#c03a2b", width=2)
    draw.ellipse([ic[0] - 5, ic[1] - 5, ic[0] + 5, ic[1] + 5], fill="#c03a2b")
    draw.ellipse([cc[0] - 4, cc[1] - 4, cc[0] + 4, cc[1] + 4], fill="#1f8a4c")

    # 图例（左上）+ 偏移箭头（仅在 bad 时）
    draw.text((x0 + 20, panel_y + 17), case["label"], font=f_label, fill="#181c20")
    if case["bad"]:
        ax = cc[0] + 174
        draw.line([(ax, cc[1] - 16), (ax, cc[1] + 16)], fill="#c03a2b", width=2)
        draw.polygon([(ax, cc[1] - 20), (ax - 5, cc[1] - 10), (ax + 5, cc[1] - 10)], fill="#c03a2b")
        draw.text((ax + 10, cc[1] - 16), "6px", font=font(FONT_MONO, 15), fill="#c03a2b")

    # 底部说明
    by = panel_y + panel_h - 58
    draw.line([(x0 + 20, by - 10), (x0 + panel_w - 20, by - 10)], fill="#e5e8ed", width=1)
    draw.text((x0 + 20, by), case["sub"], font=f_small, fill="#41484d")
    vcolor = "#c03a2b" if case["bad"] else "#1f6b3d"
    vbg = "#f9dedc" if case["bad"] else "#d5efdc"
    tw = draw.textlength(case["verdict"], font=f_verdict)
    draw.rounded_rectangle([x0 + panel_w - 20 - tw - 24, by + 24, x0 + panel_w - 20, by + 56], radius=17, fill=vbg)
    draw.text((x0 + panel_w - 20 - tw - 12, by + 28), case["verdict"], font=f_verdict, fill=vcolor)

draw.text((PAD, H - 26), "原型数据：shots/measurements.json（A/B、1440/390 的圆心—图标中心偏差均为 0.00px）。旧图来自 docs/testing/evidence/2026-12-22/archive-and-empty/02-empty-nested.png，只作对照。", font=font(FONT_CJK, 12), fill="#71787e")
out = SHOTS / "empty-icon-centering.png"
canvas.save(out)
print("wrote", out, canvas.size)
