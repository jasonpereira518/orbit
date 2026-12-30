#!/usr/bin/env bash
# Vercel install step (vercel.json `installCommand`).
#
# The build cache restores node_modules, but `npm ci` deletes and reinstalls it every time: ~37s
# of every build, for a lockfile that changes in about one merge in twenty. So reuse the restored
# tree when it came from this exact lockfile, .npmrc, Node and npm, and run `npm ci` otherwise.
# ci.yml reuses its node_modules the same way.
#
# It is all or nothing on purpose: never `npm install` on top of a restored tree, which crashes
# npm 12 when a lockfile drops one of two packages sharing a bin name (e067f8ed3).
#
# To force a full install, set ORBIT_FULL_INSTALL=1 or redeploy without the build cache.
set -euo pipefail

key_file=node_modules/.orbit-install-key
key="$(cat package-lock.json .npmrc | git hash-object --stdin) node $(node -v) npm $(npm -v)"

if [ "${ORBIT_FULL_INSTALL:-}" != "1" ] && [ "$(cat "$key_file" 2>/dev/null)" = "$key" ]; then
  echo "vercel-install: reusing cached node_modules ($key)"
else
  npm ci --no-audit --no-fund
  # Written last, so a failed or interrupted install is never reused.
  echo "$key" > "$key_file"
  echo "vercel-install: installed node_modules ($key)"
fi

# TypeScript 7 for `typecheck:fast`: two packages, under a second.
npm ci --prefix scripts/ts7 --no-audit --no-fund
