#!/usr/bin/env bash
# Vercel build step (vercel.json `buildCommand`). The order matters: a missing variable or a type
# error must stop the build before the migration writes to the database (docs/adr/0009).
#
# Previews skip the type-check (~35s): CI's required `typecheck · lint · build` job runs it on the
# same push and blocks the merge. Production, and anything unrecognised, always runs it: parallel
# PRs each pass alone, and main is the first place they meet.
set -euo pipefail

npm run check:env
if [ "${VERCEL_ENV:-}" = "preview" ]; then
  echo "vercel-build: preview, leaving the type-check to CI"
else
  npm run typecheck:fast
fi
npm run db:migrate

# Turbopack's compile cache halves production's compile, but only when it was saved under the same
# compile-wide settings. After those change, a build using it takes over ten minutes and can run out
# of memory, and a failed build saves no cache, so a retry hits the same one (Dec 29 2026,
# https://github.com/vercel/next.js/issues/99579). So production alone uses it (next.config.ts), only
# while these files are unchanged, and gives up on it after five minutes. It is saved under a name
# Next does not look for: a preview of an older branch can restore production's cache.
cache=.next/cache/turbopack
saved=.next/cache/turbopack-production
key="$(cat next.config.ts package-lock.json tsconfig.json postcss.config.mjs | git hash-object --stdin)"
rm -rf "$cache"

if [ "${VERCEL_ENV:-}" != "production" ]; then
  rm -rf "$saved"
  npm run build
  exit
fi

if [ "$(cat "$saved.key" 2>/dev/null)" = "$key" ] && [ -d "$saved" ]; then
  echo "vercel-build: reusing production's compile cache ($key)"
  mv "$saved" "$cache"
  status=0
  timeout 300 npm run build || status=$?
  if [ "$status" = 124 ]; then
    echo "vercel-build: still building after 5 minutes, starting again without the compile cache"
    rm -rf "$cache"
    npm run build
  elif [ "$status" != 0 ]; then
    exit "$status"
  fi
else
  echo "vercel-build: no compile cache for these settings, building without one ($key)"
  rm -rf "$saved"
  npm run build
fi

if [ -d "$cache" ]; then
  mv "$cache" "$saved"
  echo "$key" > "$saved.key"
fi
