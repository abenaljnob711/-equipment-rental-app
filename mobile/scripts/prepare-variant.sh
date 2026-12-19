#!/usr/bin/env bash
set -euo pipefail

VARIANT="${1:?Usage: prepare-variant.sh admin|manager|worker}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOBILE_DIR="$REPO_ROOT/mobile"
WEB_DIR="$MOBILE_DIR/www"
API_URL="https://equipment-rental-app-4zpm.onrender.com"
LOCAL_URL="http://localhost:3000"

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
if [[ ! -f "$SOURCE_PATH" ]]; then
  echo "ERROR: required root interface '$SOURCE' was not found." >&2
  exit 1
fi

mkdir -p "$WEB_DIR"
cp "$SOURCE_PATH" "$WEB_DIR/index.html"

# Manager's localhost defaults are replaced only in its packaged copy.
# The replacement is count-independent: zero, one, or many occurrences are
# accepted, provided the final packaged page contains the exact production URL.
if [[ "$VARIANT" == "manager" ]]; then
  python3 - "$WEB_DIR/index.html" "$LOCAL_URL" "$API_URL" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
local_url, api_url = sys.argv[2], sys.argv[3]
if api_url not in s and local_url not in s:
    raise SystemExit(
        "ERROR: manager.html contains neither the required Render URL nor "
        "the expected localhost default; refusing to build an unconfigured app."
    )
count = s.count(local_url)
if count:
    s = s.replace(local_url, api_url)
    p.write_text(s, encoding="utf-8")
print(f"Manager packaged page: replaced {count} localhost URL occurrence(s).")
if api_url not in s:
    raise SystemExit("ERROR: required Render server URL is missing from packaged manager page.")
PY
else
  # Admin and worker interfaces are copied byte-for-byte. Validate their
  # configured server URL without changing their contents or auth behavior.
  python3 - "$WEB_DIR/index.html" "$API_URL" "$SOURCE" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
content = p.read_text(encoding="utf-8")
api_url, source = sys.argv[2], sys.argv[3]
if api_url not in content:
    raise SystemExit(
        f"ERROR: {source} does not contain the required server URL {api_url}. "
        "The source interface was not modified; correct its existing configuration first."
    )
print(f"Verified required Render server URL in {source}; source copied unchanged.")
PY
fi

# Confirm the final packaged web page always contains the intended server URL.
grep -Fq "$API_URL" "$WEB_DIR/index.html" || {
  echo "ERROR: packaged $SOURCE does not point to $API_URL." >&2
  exit 1
}

# Set app-specific name and package ID without touching root package.json.
python3 - "$MOBILE_DIR/capacitor.config.json" "$APP_ID" "$APP_NAME" <<'PY'
import json, sys
from pathlib import Path
p = Path(sys.argv[1])
cfg = json.loads(p.read_text(encoding="utf-8"))
cfg["appId"] = sys.argv[2]
cfg["appName"] = sys.argv[3]
cfg["webDir"] = "www"
cfg["server"] = {"androidScheme": "https"}
p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
PY

echo "Prepared $APP_NAME ($APP_ID) from root/$SOURCE."
