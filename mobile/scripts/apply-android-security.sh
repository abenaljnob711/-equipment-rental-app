#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/android/app"
JAVA="$APP/src/main/java"
MAIN="$(find "$JAVA" -name MainActivity.java -print -quit)"
test -n "$MAIN" || { echo 'MainActivity.java not found' >&2; exit 1; }
PKG_DIR="$JAVA/com/mustajer/security"
mkdir -p "$PKG_DIR"
cp "$ROOT/android-template/app/src/main/java/com/mustajer/security/MustajerDeviceLockPlugin.java" "$PKG_DIR/"
cp "$ROOT/android-template/app/src/main/java/com/mustajer/security/MustajerStorage.java" "$PKG_DIR/"
python3 - "$MAIN" "$APP/build.gradle" "$APP/src/main/AndroidManifest.xml" <<'PY'
from pathlib import Path
import re, sys
import xml.etree.ElementTree as ET

main, gradle, manifest = map(Path, sys.argv[1:])

# Register both Capacitor plugins exactly once in MainActivity.
source = main.read_text(encoding="utf-8")
imports = [
    "import com.mustajer.security.MustajerDeviceLockPlugin;",
    "import com.mustajer.security.MustajerStorage;",
]
for item in imports:
    if item not in source:
        bridge_import = "import com.getcapacitor.BridgeActivity;"
        if bridge_import not in source:
            raise SystemExit("BridgeActivity import not found in MainActivity.java")
        source = source.replace(bridge_import, bridge_import + "\n" + item, 1)

registration_lines = [
    "        registerPlugin(MustajerDeviceLockPlugin.class);",
    "        registerPlugin(MustajerStorage.class);",
]
missing = [line for line in registration_lines if line.strip() not in source]
if missing:
    if "public void onCreate(android.os.Bundle savedInstanceState)" in source:
        raise SystemExit("MainActivity already has a custom onCreate; manual merge required")
    method = (
        "\n    @Override\n"
        "    public void onCreate(android.os.Bundle savedInstanceState) {\n"
        + "\n".join(missing) + "\n"
        "        super.onCreate(savedInstanceState);\n"
        "    }\n"
    )
    pattern = r"(public class MainActivity extends BridgeActivity\s*\{)"
    source, count = re.subn(pattern, lambda match: match.group(1) + method, source, count=1)
    if count != 1:
        raise SystemExit("MainActivity class declaration not found")
main.write_text(source, encoding="utf-8")

# Add the biometric dependency once.
g = gradle.read_text(encoding="utf-8")
dependency = 'implementation "androidx.biometric:biometric:1.1.0"'
if "androidx.biometric:biometric" not in g:
    match = re.search(r"dependencies\s*\{", g)
    if not match:
        raise SystemExit("dependencies block not found in app/build.gradle")
    g = g[:match.end()] + "\n    " + dependency + g[match.end():]
gradle.write_text(g, encoding="utf-8")

# Parse first, then update the existing application attribute rather than
# inserting a second android:allowBackup attribute into the opening tag.
xml_text = manifest.read_text(encoding="utf-8")
try:
    ET.fromstring(xml_text)
except ET.ParseError as exc:
    raise SystemExit(f"AndroidManifest.xml is invalid before security update: {exc}")

app_match = re.search(r"<application\b[^>]*>", xml_text, flags=re.DOTALL)
if not app_match:
    raise SystemExit("AndroidManifest.xml has no application start tag")
app_tag = app_match.group(0)
allow_backup = re.compile(r'\bandroid:allowBackup\s*=\s*(["\']).*?\1', flags=re.DOTALL)
if allow_backup.search(app_tag):
    updated_tag, count = allow_backup.subn('android:allowBackup="false"', app_tag, count=1)
    if count != 1:
        raise SystemExit("Could not update android:allowBackup in application tag")
else:
    updated_tag = re.sub(r"<application\b", '<application android:allowBackup="false"', app_tag, count=1)
xml_text = xml_text[:app_match.start()] + updated_tag + xml_text[app_match.end():]
try:
    ET.fromstring(xml_text)
except ET.ParseError as exc:
    raise SystemExit(f"AndroidManifest.xml is invalid after security update: {exc}")
if len(re.findall(r'\bandroid:allowBackup\s*=', updated_tag)) != 1:
    raise SystemExit("Expected exactly one android:allowBackup attribute")
if not re.search(r'\bandroid:allowBackup\s*=\s*"false"', updated_tag):
    raise SystemExit("android:allowBackup was not set to false")
manifest.write_text(xml_text, encoding="utf-8")
print("Registered Keystore/Biometric and SAF storage plugins; AndroidManifest.xml is valid.")
PY
