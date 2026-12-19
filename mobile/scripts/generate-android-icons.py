#!/usr/bin/env python3
"""Generate legacy and adaptive Android launcher icons from mobile/assets/icon.png."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "icon.png"
RES = ROOT / "android" / "app" / "src" / "main" / "res"

if not SOURCE.is_file():
    raise SystemExit(f"Missing source icon: {SOURCE}")
if not (ROOT / "android" / "app").is_dir():
    raise SystemExit("Android project must be generated before creating launcher icons.")

src = Image.open(SOURCE).convert("RGBA")

def contain_on_white(size, scale=0.56):
    """Scale the complete source canvas into the central safe zone, without cropping."""
    canvas = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    side = max(1, round(size * scale))
    artwork = src.copy()
    artwork.thumbnail((side, side), Image.Resampling.LANCZOS)
    x = (size - artwork.width) // 2
    y = (size - artwork.height) // 2
    canvas.alpha_composite(artwork, (x, y))
    return canvas.convert("RGB")

# Legacy launcher icons. The complete source image is contained, never cropped.
for density, pixels in {
    "mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192,
}.items():
    folder = RES / f"mipmap-{density}"
    folder.mkdir(parents=True, exist_ok=True)
    icon = contain_on_white(pixels)
    icon.save(folder / "ic_launcher.png", optimize=True)
    icon.save(folder / "ic_launcher_round.png", optimize=True)

# Conservative foreground scale keeps the entire logo/tool artwork inside
# Android's central adaptive-icon safe region; background remains white.
nodpi = RES / "drawable-nodpi"
nodpi.mkdir(parents=True, exist_ok=True)
contain_on_white(432).save(nodpi / "ic_launcher_foreground.png", optimize=True)

values = RES / "values"
values.mkdir(parents=True, exist_ok=True)
(values / "ic_launcher_background.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    '<resources><color name="ic_launcher_background">#FFFFFF</color></resources>\n',
    encoding="utf-8"
)

adaptive = RES / "mipmap-anydpi-v26"
adaptive.mkdir(parents=True, exist_ok=True)
xml = (
    '<?xml version="1.0" encoding="utf-8"?>\n'
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
    '    <background android:drawable="@color/ic_launcher_background" />\n'
    '    <foreground android:drawable="@drawable/ic_launcher_foreground" />\n'
    '</adaptive-icon>\n'
)
(adaptive / "ic_launcher.xml").write_text(xml, encoding="utf-8")
(adaptive / "ic_launcher_round.xml").write_text(xml, encoding="utf-8")
print("Generated legacy and adaptive launcher icons from mobile/assets/icon.png.")
