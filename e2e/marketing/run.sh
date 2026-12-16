#!/usr/bin/env bash
# Runs the marketing capture of the add-on on a PRIVATE X server (Xvfb) so that the browser window
# and the popups are drawn on a screen nobody sees, and nothing touches the desktop session.
#
#   npm run marketing:capture
#
# Environment:
#   XVFB          Xvfb binary (default "Xvfb" on PATH)
#   CHROME_PATH   browser to capture with (default: the first Chromium-family browser found, see harness/chrome.ts)
#   KEE_MARKETING_DEMO  path of demo_data.json (default ../kee-marketing/demo_data.json)
#   MARKETING_SCENES    comma-separated scene ids to capture (default: all)
# Output: marketing-out/raw/addon/*.png (gitignored). Needs a beta Chrome build (npm run build-chrome:beta) first.
set -uo pipefail
cd "$(dirname "$0")/../.."
XVFB="${XVFB:-Xvfb}"
work="$(mktemp -d)"
cleanup() { [ -n "${XPID:-}" ] && kill "$XPID" 2>/dev/null; rm -rf "$work"; }
trap cleanup EXIT

exec 3<> "$work/displayfd"
"$XVFB" -displayfd 3 -screen 0 2560x1600x24 -nolisten tcp > "$work/xvfb.log" 2>&1 &
XPID=$!
for _ in $(seq 100); do [ -s "$work/displayfd" ] && break; sleep 0.1; done
num="$(head -n1 "$work/displayfd")"
if [ -z "$num" ]; then echo "Xvfb did not start:"; cat "$work/xvfb.log"; exit 2; fi
export DISPLAY=":$num"
echo "Marketing capture on private display $DISPLAY"

npx vitest run -c vitest.marketing.config.ts
status=$?
exit $status
