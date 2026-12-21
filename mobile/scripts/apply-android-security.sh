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
main, gradle, manifest = map(Path, sys.argv[1:])
source = main.read_text()
imports = [
    "import com.mustajer.security.MustajerDeviceLockPlugin;",
    "import com.mustajer.security.MustajerStorage;",
]
for item in imports:
    if item not in source:
        source = source.replace("import com.getcapacitor.BridgeActivity;",
                                "import com.getcapacitor.BridgeActivity;\n" + item, 1)
if "registerPlugin(MustajerDeviceLockPlugin.class)" not in source or "registerPlugin(MustajerStorage.class)" not in source:
    method = """
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(MustajerDeviceLockPlugin.class);
        registerPlugin(MustajerStorage.class);
        super.onCreate(savedInstanceState);
    }
"""
    if "public void onCreate(android.os.Bundle savedInstanceState)" in source:
        raise SystemExit("MainActivity already has a custom onCreate; manual merge required")
    source = re.sub(r"(public class MainActivity extends BridgeActivity\s*\{)",
                    r"\\1" + method, source, count=1)
main.write_text(source)

g = gradle.read_text()
if "androidx.biometric:biometric" not in g:
    match = re.search(r"dependencies\s*\{", g)
    if not match:
        raise SystemExit("dependencies block not found in app/build.gradle")
    g = g[:match.end()] + '\n    implementation "androidx.biometric:biometric:1.1.0"' + g[match.end():]
gradle.write_text(g)

m = manifest.read_text()
if 'android:allowBackup="false"' not in m:
    m = re.sub(r"<application\b", '<application android:allowBackup="false"', m, count=1)
manifest.write_text(m)
print("Registered Keystore/Biometric and SAF storage plugins.")
PY
