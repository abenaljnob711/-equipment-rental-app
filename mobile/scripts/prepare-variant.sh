#!/usr/bin/env bash
set -euo pipefail

VARIANT="${1:?Usage: prepare-variant.sh admin|manager|worker}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOBILE_DIR="$REPO_ROOT/mobile"
WEB_DIR="$MOBILE_DIR/www"
API_URL="https://equipment-rental-app-4zpm.onrender.com"

case "$VARIANT" in
  admin)
    SOURCE="admin.html"
    APP_ID="com.mustajer.admin"
    APP_NAME="مُستأجر - الإدارة"
    ;;
  manager)
    SOURCE="manager.html"
    APP_ID="com.mustajer.manager"
    APP_NAME="مُستأجر - المدير"
    ;;
  worker)
    SOURCE="index.html"
    APP_ID="com.mustajer.worker"
    APP_NAME="مُستأجر - العامل"
    ;;
  *)
    echo "ERROR: unknown app variant '$VARIANT'. Use admin, manager, or worker." >&2
    exit 2
    ;;
esac

SOURCE_PATH="$REPO_ROOT/$SOURCE"
FEATURE_PATH="$REPO_ROOT/mustajer-feature-center.js"
[[ -f "$SOURCE_PATH" ]] || { echo "ERROR: required root interface '$SOURCE' was not found." >&2; exit 1; }
[[ -f "$FEATURE_PATH" ]] || { echo "ERROR: required root file 'mustajer-feature-center.js' was not found; refusing to build." >&2; exit 1; }

# Start from a clean web directory: no stale HTML, scripts, or other assets survive.
rm -rf -- "$WEB_DIR"
mkdir -p "$WEB_DIR"
cp "$SOURCE_PATH" "$WEB_DIR/index.html"
cp "$FEATURE_PATH" "$WEB_DIR/mustajer-feature-center.js"

# Copy root-level local JavaScript files referenced by this interface when present.
# The two known app bridges are also considered even if loaded dynamically.
python3 - "$SOURCE_PATH" "$REPO_ROOT" "$WEB_DIR" <<'PY'
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
import shutil, sys

source = Path(sys.argv[1])
root = Path(sys.argv[2])
web = Path(sys.argv[3])

class ScriptSources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.sources = []
    def handle_starttag(self, tag, attrs):
        if tag.lower() == "script":
            src = dict(attrs).get("src")
            if src:
                self.sources.append(src)

parser = ScriptSources()
parser.feed(source.read_text(encoding="utf-8"))
references = {"capacitor-app-bridge.js", "mustajer-device-lock.js"}
for raw in parser.sources:
    parsed = urlsplit(raw)
    candidate = parsed.path
    if parsed.scheme or parsed.netloc or not candidate or candidate.startswith("/"):
        continue
    candidate = candidate.removeprefix("./")
    # Only root-level JS files are in scope; never copy paths outside the repository root.
    if Path(candidate).name == candidate and candidate.lower().endswith(".js"):
        references.add(candidate)

for name in sorted(references):
    source_file = root / name
    if source_file.is_file():
        shutil.copy2(source_file, web / name)
        print(f"Copied root/{name} to mobile/www/{name}.")
PY

# The packaged page must be a byte-for-byte copy of its root source. Require the
# production URL to already be configured rather than rewriting the copied page.
grep -Fq "$API_URL" "$WEB_DIR/index.html" || {
  echo "ERROR: root/$SOURCE must already contain the required server URL $API_URL; refusing to modify the copied interface." >&2
  exit 1
}

# Set app-specific name and package ID without touching root package.json.
python3 - "$MOBILE_DIR/capacitor.config.json" "$APP_ID" "$APP_NAME" <<'PY'
import json, sys
from pathlib import Path
p = Path(sys.argv[1])
cfg = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
cfg["appId"] = sys.argv[2]
cfg["appName"] = sys.argv[3]
cfg["webDir"] = "www"
cfg["server"] = {"androidScheme": "https"}
p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
PY

# Print sizes and SHA-256 hashes, and require both packaged files to match root.
python3 - "$WEB_DIR" "$SOURCE_PATH" "$FEATURE_PATH" <<'PY'
import hashlib, sys
from pathlib import Path
web, root_page, root_feature = map(Path, sys.argv[1:])
def info(path):
    data = path.read_bytes()
    return len(data), hashlib.sha256(data).hexdigest()
checks = [
    ("index.html", web / "index.html", root_page),
    ("mustajer-feature-center.js", web / "mustajer-feature-center.js", root_feature),
]
for name, packaged, original in checks:
    packaged_info = info(packaged)
    root_info = info(original)
    print(f"mobile/www/{name}: {packaged_info[0]} bytes SHA-256 {packaged_info[1]}")
    print(f"root/{original.name}: {root_info[0]} bytes SHA-256 {root_info[1]}")
    if packaged_info != root_info:
        raise SystemExit(f"ERROR: mobile/www/{name} does not exactly match root/{original.name}.")
    print(f"Verified mobile/www/{name} exactly matches root/{original.name}.")
PY

echo "Prepared $APP_NAME ($APP_ID) from root/$SOURCE."
