<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Before you push

Run `npm run check:push` (typecheck, lint, cycle and source-manifest ratchets, unit tests). Most red CI
runs on this repo are a golden, snapshot or generated manifest that was not refreshed. When one differs
because you changed behaviour on purpose, run `npm run fix:generated` and review the diff before committing.
