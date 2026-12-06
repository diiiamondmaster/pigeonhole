#!/bin/bash
# publish-1.4.0.sh - publishes main as the new STABLE release (v1.4.0).
# Channel hygiene (owner policy as of 1.4.0: exactly ONE release stays
# live, period - no separate beta asset next to it):
#   - v1.4.0 replaces EVERYTHING that was live: the v1.3.0 stable
#     (release + tag deleted) AND the v1.3.0-beta.8 prerelease
#     (release + tag deleted), so /releases points at exactly one
#     download and there is never version confusion
#   - beta-channel updaters land on v1.4.0 too (it is simply the
#     newest release of any kind)
# Usage: GH_TOKEN=ghp_... bash scripts/publish-1.4.0.sh
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN env var required}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
OWNER=diiiamondmaster
REPO=pigeonhole
API="https://api.github.com"
AUTH="Authorization: Bearer $GH_TOKEN"
NOTES="$DIR/scripts/release-notes-v1.4.0.md"
ASSET="/home/z/my-project/download/Pigeonhole-1.4.0-win-x64.zip"
TAG="v1.4.0"
SUPERSEDED=("v1.3.0" "v1.3.0-beta.8")

[ -f "$ASSET" ] || { echo "asset missing: $ASSET"; exit 1; }
[ -f "$NOTES" ] || { echo "notes missing: $NOTES"; exit 1; }

echo "== token"
curl -sf -H "$AUTH" "$API/user" | python3 -c 'import json,sys;print("authenticated as", json.load(sys.stdin)["login"])'

echo "== push main branch + tag $TAG"
GIT_AUTH="http.extraheader=Authorization: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git main:main
# the tag must exist locally; create it on the current release commit if a
# run forgot (lightweight, matching every previous tag)
git -C "$DIR" rev-parse -q --verify "refs/tags/$TAG" >/dev/null || git -C "$DIR" tag "$TAG"
git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git "refs/tags/$TAG:refs/tags/$TAG"

echo "== remove the superseded releases + tags (ONE release stays live)"
for OLD in "${SUPERSEDED[@]}"; do
  OLD_ID=$(curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/tags/$OLD" | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])' 2>/dev/null || true)
  if [ -n "${OLD_ID:-}" ]; then
    curl -sf -X DELETE -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/$OLD_ID" && echo "deleted stale release $OLD (id $OLD_ID)"
  else
    echo "no live release for $OLD (already gone)"
  fi
  git -C "$DIR" -c "$GIT_AUTH" push https://github.com/$OWNER/$REPO.git ":refs/tags/$OLD" && echo "deleted tag $OLD" \
    || echo "tag $OLD not on remote (already gone)"
done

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
  "$AURL?name=Pigeonhole-1.4.0-win-x64.zip" | python3 -c 'import json,sys;a=json.load(sys.stdin);print("asset:",a["name"],a["size"],"bytes")'

echo "== verify"
curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases" | python3 -c '
import json,sys
rel = json.load(sys.stdin)
for r in rel:
    print(r["tag_name"], "prerelease" if r["prerelease"] else "STABLE", [a["name"] for a in r["assets"]])
assert len(rel) == 1, f"expected exactly one live release, found {len(rel)}"
print("one-live-release rule holds")'
echo "DONE: stable = $TAG (superseded ${SUPERSEDED[*]} retired)"
