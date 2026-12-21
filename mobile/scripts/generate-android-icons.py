from pathlib import Path
from PIL import Image
import xml.etree.ElementTree as ET
ROOT = Path(__file__).resolve().parents[1]
source = ROOT / 'assets' / 'icon.png'
im = Image.open(source).convert('RGBA')
if im.size != (1024, 1024):
    raise SystemExit(f'Expected approved 1024x1024 PNG source, got {im.size}')
# Legacy launcher density resources.
densities = {'mdpi':48,'hdpi':72,'xhdpi':96,'xxhdpi':144,'xxxhdpi':192}
for density, size in densities.items():
    folder = ROOT / 'android' / 'app' / 'src' / 'main' / 'res' / f'mipmap-{density}'
    folder.mkdir(parents=True, exist_ok=True)
    im.resize((size,size), Image.Resampling.LANCZOS).save(folder/'ic_launcher.png', optimize=True)
    im.resize((size,size), Image.Resampling.LANCZOS).save(folder/'ic_launcher_round.png', optimize=True)
# Adaptive icon: keep the whole approved artwork visible inside the safe foreground region.
fg = Image.new('RGBA',(432,432),(255,255,255,255))
art = im.resize((400,400),Image.Resampling.LANCZOS)
fg.alpha_composite(art,(16,16))
base = ROOT/'android'/'app'/'src'/'main'/'res'
(base/'drawable').mkdir(parents=True,exist_ok=True)
fg.save(base/'drawable'/'ic_launcher_foreground.png',optimize=True)
(base/'values').mkdir(parents=True,exist_ok=True)
(base/'values'/'ic_launcher_background.xml').write_text('<resources><color name="ic_launcher_background">#FFFFFF</color></resources>\n',encoding='utf-8')
(base/'mipmap-anydpi-v26').mkdir(parents=True,exist_ok=True)
(base/'mipmap-anydpi-v26'/'ic_launcher.xml').write_text('''<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/ic_launcher_background"/><foreground android:drawable="@drawable/ic_launcher_foreground"/></adaptive-icon>\n''',encoding='utf-8')
(base/'mipmap-anydpi-v26'/'ic_launcher_round.xml').write_text('''<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/ic_launcher_background"/><foreground android:drawable="@drawable/ic_launcher_foreground"/></adaptive-icon>\n''',encoding='utf-8')

# Remove Capacitor default adaptive foreground (drawable-v24 vector wins over drawable PNG on Android 7+).
for stale in [base/'drawable-v24'/'ic_launcher_foreground.xml', base/'drawable'/'ic_launcher_background.xml']:
    if stale.exists(): stale.unlink()
fg.save(base/'drawable-v24'/'ic_launcher_foreground.png',optimize=True) if (base/'drawable-v24').exists() else None
print('Generated launcher icons directly from the approved 1024x1024 PNG source (no crop or redesign).')
