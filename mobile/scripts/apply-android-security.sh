#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/android/app"
JAVA="$APP/src/main/java"
MAIN="$(find "$JAVA" -name MainActivity.java -print -quit)"

test -n "$MAIN" || { echo 'MainActivity.java not found' >&2; exit 1; }

SOURCE="$ROOT/android-template/app/src/main/java/com/mustajer/security/MustajerStorage.java"
test -s "$SOURCE" || { echo 'MustajerStorage.java source is missing' >&2; exit 1; }

PKG_DIR="$JAVA/com/mustajer/security"
mkdir -p "$PKG_DIR"
cp "$SOURCE" "$PKG_DIR/MustajerStorage.java"
test -s "$PKG_DIR/MustajerStorage.java" || { echo 'MustajerStorage.java was not copied' >&2; exit 1; }

python3 - "$MAIN" "$PKG_DIR/MustajerStorage.java" "$APP/src/main/AndroidManifest.xml" <<'PY'
from pathlib import Path
import re, sys
import xml.etree.ElementTree as ET

main, storage, manifest = map(Path, sys.argv[1:])
source = main.read_text(encoding="utf-8")
storage_import = "import com.mustajer.security.MustajerStorage;"
bridge_import = "import com.getcapacitor.BridgeActivity;"

if storage_import not in source:
    if bridge_import not in source:
        raise SystemExit("BridgeActivity import not found in MainActivity.java")
    source = source.replace(bridge_import, bridge_import + "\n" + storage_import, 1)

registration = "        registerPlugin(MustajerStorage.class);"
if registration.strip() not in source:
    if "public void onCreate(android.os.Bundle savedInstanceState)" in source:
        raise SystemExit("MainActivity already has a custom onCreate; manual merge required")
    method = (
        "\n    @Override\n"
        "    public void onCreate(android.os.Bundle savedInstanceState) {\n"
        + registration + "\n"
        "        super.onCreate(savedInstanceState);\n"
        "    }\n"
    )
    pattern = r"(public class MainActivity extends BridgeActivity\s*\{)"
    source, count = re.subn(pattern, lambda match: match.group(1) + method, source, count=1)
    if count != 1:
        raise SystemExit("MainActivity class declaration not found")
main.write_text(source, encoding="utf-8")

# Keep Android Auto Backup disabled without changing unrelated manifest attributes.
xml_text = manifest.read_text(encoding="utf-8")
try:
    ET.fromstring(xml_text)
except ET.ParseError as exc:
    raise SystemExit(f"AndroidManifest.xml is invalid before storage integration: {exc}")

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
    raise SystemExit(f"AndroidManifest.xml is invalid after storage integration: {exc}")
if len(re.findall(r'\bandroid:allowBackup\s*=', updated_tag)) != 1:
    raise SystemExit("Expected exactly one android:allowBackup attribute")
if not re.search(r'\bandroid:allowBackup\s*=\s*"false"', updated_tag):
    raise SystemExit("android:allowBackup was not set to false")
manifest.write_text(xml_text, encoding="utf-8")

# Fail closed unless the Java source, import, and registration are all present.
final_main = main.read_text(encoding="utf-8")
if not storage.is_file() or storage.stat().st_size == 0:
    raise SystemExit("MustajerStorage.java missing after integration")
if storage_import not in final_main or "registerPlugin(MustajerStorage.class);" not in final_main:
    raise SystemExit("MustajerStorage import/registration missing after integration")
if "MustajerDeviceLockPlugin" in final_main:
    raise SystemExit("Unexpected MustajerDeviceLockPlugin reference in MainActivity")
print("MustajerStorage.java copied and registered; AndroidManifest.xml validated.")
PY
