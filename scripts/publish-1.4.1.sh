#!/bin/bash
# publish-1.4.1.sh - publishes main as the new STABLE release (v1.4.1).
# Channel hygiene (two-channel policy, recorded 2026-12-06 run 16):
#   - ONE stable release on main: v1.4.1 replaces v1.4.0 (the old
#     stable release + its tag are deleted first, one-live-release rule)
#     and /releases/latest moves to v1.4.1
#   - ONE live beta prerelease: the current v1.4.1-beta.N prerelease on
#     the beta branch STAYS live (deliberately NOT in SUPERSEDED) - the
#     beta channel keeps its vehicle; the app's updater resolves the
#     overlap by full semver, so beta riders are offered v1.4.1 itself
#   - after this script: the beta branch fast-forwards to the release
#     chore commit (promotion recipe step, done by the run)
# Usage: GH_TOKEN=ghp_... bash scripts/publish-1.4.1.sh
set -euo pipefail

: "${GH_TOKEN:?GH_TOKEN env var required}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
OWNER=diiiamondmaster
REPO=pigeonhole
API="https://api.github.com"
AUTH="Authorization: Bearer $GH_TOKEN"
NOTES="$DIR/scripts/release-notes-v1.4.1.md"
ASSET="/home/z/my-project/download/Pigeonhole-1.4.1-win-x64.zip"
TAG="v1.4.1"
SUPERSEDED=("v1.4.0")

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

echo "== remove the superseded STABLE releases + tags (the beta prerelease stays)"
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
  "$AURL?name=Pigeonhole-1.4.1-win-x64.zip" | python3 -c 'import json,sys;a=json.load(sys.stdin);print("asset:",a["name"],a["size"],"bytes")'

echo "== verify (two channels: exactly ONE stable + ONE beta prerelease)"
curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases" | python3 -c '
import json,sys
rel = json.load(sys.stdin)
for r in rel:
    print(r["tag_name"], "prerelease" if r["prerelease"] else "STABLE", [a["name"] for a in r["assets"]])
stable = [r for r in rel if not r["prerelease"]]
pre = [r for r in rel if r["prerelease"]]
snames = [r["tag_name"] for r in stable]
pnames = [r["tag_name"] for r in pre]
assert len(stable) == 1 and snames[0] == "v1.4.1", "expected exactly one stable release (v1.4.1), found %s" % snames
assert len(pre) == 1, "expected exactly one beta prerelease, found %s" % pnames
print("two-channel rule holds: stable v1.4.1 + beta prerelease " + pnames[0])'
curl -sf -H "$AUTH" "$API/repos/$OWNER/$REPO/releases/latest" | python3 -c 'import json,sys;print("/releases/latest =", json.load(sys.stdin)["tag_name"])'
echo "DONE: stable = $TAG (superseded ${SUPERSEDED[*]} retired; beta prerelease kept live)"
