"""生成耳读的 App 图标（PNG）。用法：python scripts/make_icons.py"""
from pathlib import Path
import math

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

INK = (33, 31, 27, 255)
INK_TOP = (46, 42, 35, 255)
CREAM = (247, 243, 234, 255)
CLAY = (196, 106, 62, 255)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    "/System/Library/Fonts/PingFang.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    r"C:\Windows\Fonts\simsun.ttc",
]


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    raise SystemExit("找不到可用的中文字体，请在 FONT_CANDIDATES 里补一个路径")


def vertical_gradient(size: int, top, bottom) -> Image.Image:
    img = Image.new("RGB", (1, size))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        px[0, y] = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
    return img.resize((size, size), Image.BILINEAR)


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size * 4, size * 4), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, size * 4 - 1, size * 4 - 1], radius=radius * 4, fill=255)
    return mask.resize((size, size), Image.LANCZOS)


def draw_mark(size: int, *, padding_ratio: float, radius_ratio: float) -> Image.Image:
    base = vertical_gradient(size, INK_TOP, INK).convert("RGBA")
    mask = rounded_mask(size, int(size * radius_ratio))
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(base, (0, 0), mask)

    draw = ImageDraw.Draw(canvas)
    pad = int(size * padding_ratio)
    inner = size - pad * 2

    # 耳字（加一点描边，让小尺寸下也够粗）
    glyph_size = int(inner * 0.80)
    font = load_font(glyph_size)
    bbox = draw.textbbox((0, 0), "耳", font=font, stroke_width=int(size * 0.008))
    gw, gh = bbox[2] - bbox[0], bbox[3] - bbox[1]
    gx = (size - gw) / 2 - bbox[0]
    gy = (size - gh) / 2 - bbox[1] - inner * 0.045
    draw.text((gx, gy), "耳", font=font, fill=CREAM,
              stroke_width=int(size * 0.009), stroke_fill=CREAM)

    # 右下角三道陶土色声波
    cx, cy = size * 0.745, size * 0.775
    radius_base = inner * 0.085
    for i, alpha in enumerate((235, 165, 95)):
        r = radius_base * (1 + i * 0.78)
        box = [cx - r, cy - r, cx + r, cy + r]
        draw.arc(box, start=-58, end=58, fill=(196, 106, 62, alpha), width=max(2, int(size * 0.019)))
    dot = inner * 0.028
    draw.ellipse([cx - dot, cy - dot, cx + dot, cy + dot], fill=CLAY)
    return canvas


def main() -> None:
    # 常规图标（圆角）
    big = draw_mark(1024, padding_ratio=0.14, radius_ratio=0.225)
    big.save(OUT / "icon-1024.png")
    for s in (512, 192, 180):
        big.resize((s, s), Image.LANCZOS).save(OUT / f"icon-{s}.png")
    big.resize((180, 180), Image.LANCZOS).save(OUT / "apple-touch-icon.png")

    # maskable：满幅、留安全边距
    maskable = draw_mark(1024, padding_ratio=0.26, radius_ratio=0.5)
    maskable.resize((512, 512), Image.LANCZOS).save(OUT / "icon-maskable-512.png")

    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="耳读">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2e2a23"/>
      <stop offset="1" stop-color="#211f1b"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="115" fill="url(#g)"/>
  <text x="256" y="322" text-anchor="middle" font-family="Songti SC, SimSun, serif"
        font-size="300" fill="#f7f3ea">耳</text>
  <g fill="none" stroke="#c46a3e" stroke-linecap="round" stroke-width="9">
    <path d="M382 396a26 26 0 0 1 0 36"/>
    <path d="M400 380a50 50 0 0 1 0 68"/>
    <path d="M417 365a74 74 0 0 1 0 98"/>
  </g>
  <circle cx="382" cy="414" r="9" fill="#c46a3e"/>
</svg>
'''
    (OUT / "icon.svg").write_text(svg, encoding="utf-8")
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
