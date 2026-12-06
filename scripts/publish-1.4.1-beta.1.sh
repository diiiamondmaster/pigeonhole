#!/bin/bash
# publish-1.4.1-beta.1.sh - publishes the beta branch as the new PRE-RELEASE.
# Channel hygiene (same rules as every beta publish):
#   - ONE beta release: v1.4.1-beta.1 (no previous beta release is live -
#     v1.3.0-beta.8 was already retired when v1.4.0 shipped, so SUPERSEDED
#     is empty and the retirement block is skipped)
#   - ONE stable release: v1.4.0 stays live, untouched, /releases/latest
#     keeps pointing at it
#   - the beta branch carries exactly this code
# Usage: GH_TOKEN=ghp_... bash scripts/publish-1.4.1-beta.1.sh
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN env var required}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
OWNER=diiiamondmaster
REPO=pigeonhole
API="https://api.github.com"
AUTH="Authorization: Bearer $GH_TOKEN"
NOTES="$DIR/scripts/release-notes-v1.4.1-beta.1.md"
ASSET="/home/z/my-project/download/Pigeonhole-1.4.1-beta.1-win-x64.zip"
TAG="v1.4.1-beta.1"
SUPERSEDED=""

[ -f "$ASSET" ] || { echo "asset missing: $ASSET"; exit 1; }
[ -f "$NOTES" ] || { echo "notes missing: $NOTES"; exit 1; }

echo "== token"
curl -sf -H "$AUTH" "$API/user" | python3 -c 'import json,sys;print("authenticated as", json.load(sys.stdin)["login"])'

echo "== push beta branch + tag $TAG"
GIT_AUTH="http.extraheader=Authorization: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git beta:beta
# the tag must exist locally; create it on the current release commit if a
# run forgot (lightweight, matching every previous beta tag)
git -C "$DIR" rev-parse -q --verify "refs/tags/$TAG" >/dev/null || git -C "$DIR" tag "$TAG"
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git "refs/tags/$TAG:refs/tags/$TAG"

if [ -n "$SUPERSEDED" ]; then
  echo "== remove the superseded beta release + tag (one beta stays live)"
  OLD_ID=$(curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/tags/$SUPERSEDED" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])' 2>/dev/null || true)
  if [ -n "${OLD_ID:-}" ]; then
    curl -sf -X DELETE -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/$OLD_ID" && echo "deleted stale release $OLD_ID"
  fi
  git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git ":refs/tags/$SUPERSEDED" && echo "deleted tag $SUPERSEDED"
else
  echo "== no superseded beta release (channel was empty; beta.8 retired with the v1.4.0 ship)"
fi

echo "== create the prerelease $TAG (stable v1.4.0 untouched)"
BODY="$(python3 -c "import json;print(json.dumps(open('$NOTES').read()))")"
RESP=$(curl -sf -X POST -H "$AUTH" -H 'Accept: application/vnd.github+json' \
  "$API/repos/$OWNER/$REPO/releases" \
  -d "{\"tag_name\":\"$TAG\",\"target_commitish\":\"beta\",\"name\":\"Pigeonhole $TAG\",\"body\":$BODY,\"prerelease\":true}")
RID=$(echo "$RESP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
echo "release $RID created"

echo "== upload the zip"
AURL=$(echo "$RESP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["upload_url"].replace("{?name,label}",""))')
curl -sf -X POST -H "$AUTH" -H 'Content-Type: application/zip' \
  --data-binary "@$ASSET" \
  "$AURL?name=Pigeonhole-1.4.1-beta.1-win-x64.zip" | python3 -c 'import json,sys;a=json.load(sys.stdin);print("asset:",a["name"],a["size"],"bytes")'

echo "== verify"
curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases" | python3 -c '
import json,sys
for r in json.load(sys.stdin):
    print(r["tag_name"], "prerelease" if r["prerelease"] else "STABLE", [a["name"] for a in r["assets"]])'
echo "DONE: beta channel = $TAG, stable = v1.4.0"
