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
npm run build
