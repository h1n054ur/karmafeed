#!/usr/bin/env bash
# Copies GitNotify's generic Discord files into src/discord/kit/ from a GitNotify commit, with a provenance header.
# Kit files are never edited here: change them in GitNotify and re-run this. Karmafeed-only code lives outside kit/.
#
#   bun run kit:sync [path-to-gitnotify-checkout] [commit]     (defaults: ../../gitnotify, origin's main; run from cloud/)
#
# A local checkout fetches its own origin first. Without one, GitNotify's public repository is cloned into a
# temporary directory instead (GITNOTIFY_REPO overrides the address).
set -euo pipefail

GITNOTIFY_REPO="${GITNOTIFY_REPO:-https://github.com/bts-io/gitnotify.git}"
SRC="${1:-../../gitnotify}"
if [ -d "$SRC/.git" ]; then
  git -C "$SRC" fetch --quiet origin main
else
  SRC="$(mktemp -d)"
  trap 'rm -rf "$SRC"' EXIT
  git clone --quiet "$GITNOTIFY_REPO" "$SRC"
fi
REF="${2:-origin/main}"
SHA="$(git -C "$SRC" rev-parse --short "$REF")"
DEST="src/discord/kit"
FILES=(verify.ts crypto.ts message.ts send.ts rest.ts spinner.ts)

mkdir -p "$DEST"
for f in "${FILES[@]}"; do
  {
    echo "// Kit: copied from GitNotify cloud/src/discord/$f @ $SHA by scripts/sync-kit.sh. Do not edit here."
    git -C "$SRC" show "$REF:cloud/src/discord/$f" |
      sed -e 's/GITNOTIFY_MASTER_KEY/KARMAFEED_MASTER_KEY/g' \
        -e 's#DiscordBot (https://[^,]*/github-discord-notify, [0-9.]*#DiscordBot (https://karmafeed.app, 0.2.0#g' \
        -e 's/gitnotify_loading/karmafeed_loading/g'
  } >"$DEST/$f"
done
echo "$SHA" >"$DEST/SOURCE"
echo "kit synced from GitNotify $SHA: ${FILES[*]}"
