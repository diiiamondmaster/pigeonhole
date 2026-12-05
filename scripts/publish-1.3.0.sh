#!/bin/bash
# publish-1.3.0.sh - publishes main as the new STABLE release (v1.3.0).
# Channel hygiene (the stable publish rules):
#   - ONE stable release: v1.3.0 replaces v1.2.0 (release + tag deleted),
#     /releases/latest points at v1.3.0
#   - the live beta prerelease (v1.3.0-beta.8) is NOT touched - one
#     stable + one beta stay live, per the one-live-release rule
#   - main carries exactly this code (merge --no-ff from beta + release
#     chore); the v1.3.0 tag must point at this commit
# Usage: GH_TOKEN=ghp_... bash scripts/publish-1.3.0.sh
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN env var required}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
OWNER=diiiamondmaster
REPO=pigeonhole
API="https://api.github.com"
AUTH="Authorization: Bearer $GH_TOKEN"
NOTES="$DIR/scripts/release-notes-v1.3.0.md"
ASSET="/home/z/my-project/download/Pigeonhole-1.3.0-win-x64.zip"
TAG="v1.3.0"
SUPERSEDED="v1.2.0"

[ -f "$ASSET" ] || { echo "asset missing: $ASSET"; exit 1; }
[ -f "$NOTES" ] || { echo "notes missing: $NOTES"; exit 1; }

echo "== token"
curl -sf -H "$AUTH" "$API/user" | python3 -c 'import json,sys;print("authenticated as", json.load(sys.stdin)["login"])'

echo "== push main branch + tag $TAG"
GIT_AUTH="http.extraheader=Authorization: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git main:main
# the tag must exist locally; create it on the current release commit if a
# run forgot (lightweight, matching every previous tag - run 3's fix)
git -C "$DIR" rev-parse -q --verify "refs/tags/$TAG" >/dev/null || git -C "$DIR" tag "$TAG"
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git "refs/tags/$TAG:refs/tags/$TAG"

echo "== remove the superseded STABLE release + tag (one stable stays live; beta prerelease untouched)"
OLD_ID=$(curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/tags/$SUPERSEDED" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])' 2>/dev/null || true)
if [ -n "${OLD_ID:-}" ]; then
  curl -sf -X DELETE -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/$OLD_ID" && echo "deleted stale stable release $OLD_ID"
fi
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git ":refs/tags/$SUPERSEDED" && echo "deleted tag $SUPERSEDED"

echo "== create the STABLE release $TAG (prerelease:false, target_commitish=main)"
BODY="$(python3 -c "import json;print(json.dumps(open('$NOTES').read()))")"
RESP=$(curl -sf -X POST -H "$AUTH" -H 'Accept: application/vnd.github+json' \
  "$API/repos/$OWNER/$REPO/releases" \
  -d "{\"tag_name\":\"$TAG\",\"target_commitish\":\"main\",\"name\":\"Pigeonhole $TAG\",\"body\":$BODY,\"prerelease\":false}")
RID=$(echo "$RESP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
echo "release $RID created"

echo "== upload the zip"
AURL=$(echo "$RESP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["upload_url"].replace("{?name,label}",""))')
curl -sf -X POST -H "$AUTH" -H 'Content-Type: application/zip' \
  --data-binary "@$ASSET" \
  "$AURL?name=Pigeonhole-1.3.0-win-x64.zip" | python3 -c 'import json,sys;a=json.load(sys.stdin);print("asset:",a["name"],a["size"],"bytes")'

echo "== verify"
curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases" | python3 -c '
import json,sys
for r in json.load(sys.stdin):
    print(r["tag_name"], "prerelease" if r["prerelease"] else "STABLE", [a["name"] for a in r["assets"]])'
echo "DONE: stable = $TAG (superseded $SUPERSEDED retired), beta prerelease v1.3.0-beta.8 stays live"
