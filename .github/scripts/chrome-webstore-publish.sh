#!/usr/bin/env bash
# Upload a ZIP to the Chrome Web Store and submit it for publishing, using Chrome Web Store API v2.
# https://developer.chrome.com/docs/webstore/using-api
#
# Usage: chrome-webstore-publish.sh <extension-id> <zip-file> <DEFAULT_PUBLISH|STAGED_PUBLISH>
#
#   DEFAULT_PUBLISH  publish to the item's current audience as soon as review approves it
#   STAGED_PUBLISH   after review approves it, hold it until someone presses Publish in the
#                    Developer Dashboard
#
# Required environment (supplied by the calling workflow):
#   CHROME_PUBLISHER_ID    Developer Dashboard > Account > Publisher ID
#   CHROME_CLIENT_ID       OAuth client (Web application type)
#   CHROME_CLIENT_SECRET
#   CHROME_REFRESH_TOKEN   Refresh token for the scope https://www.googleapis.com/auth/chromewebstore
#
# v2 has no "trusted testers" publish target. Who can install an item is the visibility setting
# of the item itself in the Developer Dashboard and the API always publishes with that setting.
set -euo pipefail

EXTENSION_ID="${1:?extension id missing}"
ZIP_FILE="${2:?zip file missing}"
PUBLISH_TYPE="${3:-DEFAULT_PUBLISH}"

for v in CHROME_PUBLISHER_ID CHROME_CLIENT_ID CHROME_CLIENT_SECRET CHROME_REFRESH_TOKEN; do
    if [ -z "${!v:-}" ]; then
        echo "::error::Environment variable $v is not set"
        exit 1
    fi
done
case "$PUBLISH_TYPE" in
    DEFAULT_PUBLISH | STAGED_PUBLISH) ;;
    *)
        echo "::error::Unsupported publish type: $PUBLISH_TYPE"
        exit 1
        ;;
esac
[ -f "$ZIP_FILE" ] || { echo "::error::$ZIP_FILE not found"; exit 1; }

ITEM="publishers/${CHROME_PUBLISHER_ID}/items/${EXTENSION_ID}"
API="https://chromewebstore.googleapis.com"

# Calls curl, prints the response body to stdout, and fails (showing the body, which
# curl -f would hide) on a non-2xx response.
api() {
    local out status
    out="$(mktemp)"
    status="$(curl -sS -o "$out" -w '%{http_code}' -H "Authorization: Bearer ${ACCESS_TOKEN}" "$@")"
    if [ "${status:0:1}" != "2" ]; then
        echo "::error::Chrome Web Store API returned HTTP $status" >&2
        cat "$out" >&2
        rm -f "$out"
        return 1
    fi
    cat "$out"
    rm -f "$out"
}

echo "Requesting access token"
ACCESS_TOKEN="$(curl -sS --fail-with-body https://oauth2.googleapis.com/token \
    --data-urlencode "client_id=${CHROME_CLIENT_ID}" \
    --data-urlencode "client_secret=${CHROME_CLIENT_SECRET}" \
    --data-urlencode "refresh_token=${CHROME_REFRESH_TOKEN}" \
    --data-urlencode "grant_type=refresh_token" | jq -er .access_token)"
echo "::add-mask::${ACCESS_TOKEN}"

echo "Uploading $ZIP_FILE to ${EXTENSION_ID}"
UPLOAD_RESPONSE="$(api -X POST -T "$ZIP_FILE" "${API}/upload/v2/${ITEM}:upload")"
echo "$UPLOAD_RESPONSE" | jq -c .
UPLOAD_STATE="$(echo "$UPLOAD_RESPONSE" | jq -r '.uploadState // "UNKNOWN"')"

# Uploads can complete asynchronously; wait for the outcome (up to ~5 minutes).
for _ in $(seq 1 30); do
    case "$UPLOAD_STATE" in
        IN_PROGRESS | UPLOAD_IN_PROGRESS) ;;
        *) break ;;
    esac
    sleep 10
    UPLOAD_STATE="$(api "${API}/v2/${ITEM}:fetchStatus" | jq -r '.lastAsyncUploadState // "UNKNOWN"')"
    echo "Upload state: $UPLOAD_STATE"
done

case "$UPLOAD_STATE" in
    SUCCEEDED | SUCCESS) ;;
    *)
        echo "::error::Upload did not succeed (state: $UPLOAD_STATE)"
        exit 1
        ;;
esac

echo "Submitting with publishType=${PUBLISH_TYPE}"
PUBLISH_RESPONSE="$(api -X POST -H 'Content-Type: application/json' \
    -d "{\"publishType\": \"${PUBLISH_TYPE}\"}" "${API}/v2/${ITEM}:publish")"
echo "$PUBLISH_RESPONSE" | jq -c .

STATE="$(echo "$PUBLISH_RESPONSE" | jq -r '.state // "UNKNOWN"')"
case "$STATE" in
    REJECTED | CANCELLED)
        echo "::error::Submission ended in state $STATE"
        exit 1
        ;;
esac
echo "Done. Item state: $STATE"
