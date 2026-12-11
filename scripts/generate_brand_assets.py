"""
Generates the freecity brand assets (app icon, splash source, Play Store
icon and feature graphic) using Pillow only — no network required.
Run with: python3 -I scripts/generate_brand_assets.py
"""
import math
from PIL import Image, ImageDraw, ImageFont

DARK = (22, 24, 44)        # #16182c — matches index.html dark body color
LIGHT = (242, 243, 250)    # #f2f3fa — matches index.html light body color
ACCENT = (124, 196, 158)   # soft green accent — "free / libre" feel

POPPINS_BOLD = "/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf"
POPPINS_MED = "/usr/share/fonts/truetype/google-fonts/Poppins-Medium.ttf"
POPPINS_REG = "/usr/share/fonts/truetype/google-fonts/Poppins-Regular.ttf"


def draw_pin_mark(draw: ImageDraw.ImageDraw, cx: int, cy: int, scale: float, color):
    """Draws a map-pin with a small ring (radius) and a free/culture dot inside."""
    r = scale * 0.34  # head radius of the pin
    tail = scale * 0.62

    # Teardrop pin: circle + triangle tail
    draw.ellipse(
        [cx - r, cy - r - tail * 0.18, cx + r, cy + r - tail * 0.18],
        fill=color,
    )
    tail_top_y = cy + r * 0.55 - tail * 0.18
    draw.polygon(
        [
            (cx - r * 0.62, tail_top_y - r * 0.08),
            (cx + r * 0.62, tail_top_y - r * 0.08),
            (cx, cy + tail),
        ],
        fill=color,
    )

    # Hole punched in the middle of the pin head (brand dark color)
    hole_r = r * 0.42
    hole_cy = cy - tail * 0.18
    draw.ellipse([cx - hole_r, hole_cy - hole_r, cx + hole_r, hole_cy + hole_r], fill=DARK)

    # Small accent dot centered in the hole = "free spot nearby"
    dot_r = hole_r * 0.42
    draw.ellipse(
        [cx - dot_r, hole_cy - dot_r, cx + dot_r, hole_cy + dot_r],
        fill=ACCENT,
    )


def draw_radius_ring(draw: ImageDraw.ImageDraw, cx: int, cy: int, radius: int, width: int, color):
    draw.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], outline=color, width=width)


def make_app_icon(size: int, bg=DARK, fg=LIGHT) -> Image.Image:
    img = Image.new("RGB", (size, size), bg)
    draw = ImageDraw.Draw(img)
    cx, cy = size // 2, int(size * 0.52)
    draw_radius_ring(draw, cx, int(size * 0.48), int(size * 0.40), max(2, size // 90), (255, 255, 255))
    draw_pin_mark(draw, cx, cy, size * 0.30, fg)
    return img


def make_splash(size=2732, bg=DARK, fg=LIGHT) -> Image.Image:
    img = Image.new("RGB", (size, size), bg)
    draw = ImageDraw.Draw(img)
    cx, cy = size // 2, size // 2
    draw_pin_mark(draw, cx, cy, size * 0.14, fg)
    try:
        font = ImageFont.truetype(POPPINS_BOLD, int(size * 0.07))
        text = "freecity"
        bbox = draw.textbbox((0, 0), text, font=font)
        tw = bbox[2] - bbox[0]
        draw.text((cx - tw / 2, cy + size * 0.11), text, font=font, fill=fg)
    except Exception as e:
        print("font warn:", e)
    return img


def make_feature_graphic(w=1024, h=500, bg=DARK, fg=LIGHT) -> Image.Image:
    img = Image.new("RGB", (w, h), bg)
    draw = ImageDraw.Draw(img)

    # Subtle radius rings in the background (decorative)
    for r, a in [(420, 28), (300, 40), (190, 60)]:
        ring = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        rd = ImageDraw.Draw(ring)
        rd.ellipse([w - 260 - r, h // 2 - r, w - 260 + r, h // 2 + r], outline=(255, 255, 255, a), width=3)
        img.paste(Image.alpha_composite(img.convert("RGBA"), ring).convert("RGB"), (0, 0))

    # Pin mark on the right side
    draw = ImageDraw.Draw(img)
    draw_pin_mark(draw, w - 260, h // 2, 150, fg)

    # Wordmark + tagline on the left
    title_font = ImageFont.truetype(POPPINS_BOLD, 108)
    tagline_font = ImageFont.truetype(POPPINS_REG, 34)
    draw.text((70, h * 0.24), "freecity", font=title_font, fill=fg)
    draw.text((74, h * 0.24 + 150), "Cultura y servicios gratuitos cerca de ti", font=tagline_font, fill=(200, 203, 219))
    return img


if __name__ == "__main__":
    import os
    base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

    icon_1024 = make_app_icon(1024)
    icon_1024.save(os.path.join(base, "resources", "icon.png"))

    splash = make_splash(2732)
    splash.save(os.path.join(base, "resources", "splash.png"))

    icon_512 = make_app_icon(512)
    icon_512.save(os.path.join(base, "store-assets", "icon-512.png"))

    feature = make_feature_graphic(1024, 500)
    feature.save(os.path.join(base, "store-assets", "feature-graphic-1024x500.png"))

    print("OK: resources/icon.png, resources/splash.png, store-assets/icon-512.png, store-assets/feature-graphic-1024x500.png")
