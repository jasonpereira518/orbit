/**
 * Runs the smoke scripts as a suite, with a nonzero exit code, a summary, and a
 * structural guard that keeps them safe to run anywhere.
 *
 * Every script under `scripts/smoke-*.ts` is an executable spec with prose output and its
 * own exit code. What was missing was the harness: something that runs them all, fails
 * loudly, and — the important part — refuses to run a database-tier script that does not
 * start with `scripts/smoke/_env.ts`, because that preamble is the only thing standing
 * between "smoke test" and "delete rows in the shared Neon database".
 *
 * Tiers:
 *   pure    — no database, no network. Safe anywhere.
 *   pglite  — uses `getDb()` against a throwaway PGlite directory (via the preamble).
 *   manual  — wall-clock budgets or long runs; not part of `--ci`.
 *   bug     — `smoke-bug-*.ts`: a defect documented but not yet fixed. Each one asserts the
 *             CORRECT behaviour, so it fails while the bug is there (see
 *             scripts/smoke/check.ts → knownBug). Not part of `--ci`; `--bugs` runs only
 *             these and inverts the verdict: exit 3 (still broken, as documented) passes,
 *             exit 0 means the bug is FIXED and fails the run until the script is promoted
 *             to an ordinary tier, and any other exit is a real failure.
 *
 * Scripts run SEQUENTIALLY: PGlite is single-writer, and the pglite tier shares one
 * throwaway directory per run so the DDL bootstraps once, not fifty times.
 *
 * `--shard i/n` runs one share of the suite (1-based i) so CI can split it across
 * machines. Each shard is its own process with its own PGlite directory, so the
 * single-writer rule still holds, and the shards together cover every script exactly once.
 * The shares are balanced by how long each script took last time (scripts/smoke-timings.json,
 * see `shardOf`): a plain every-n-th split left the slowest shard ~70% over the fastest.
 * `--list` prints the selection and exits, for checking a partition without running it.
 *
 * Run: npx tsx scripts/run-smoke.ts [--ci | --bugs] [--check] [--shard i/n] [--list] [--only <name>...]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EXIT_KNOWN_BUG } from "./smoke/check";

type Tier = "pure" | "pglite" | "manual" | "bug";

/** Every smoke script, by tier. `--check` fails when a script on disk is missing here. */
const MANIFEST: Record<string, Tier> = {
  "smoke-orbit-voice": "pglite",
  "smoke-contacts-search-enrichment": "pglite",
  // pure ------------------------------------------------------------------------------
  "smoke-test-harness": "pure", // the fixtures, fetch mock and known-bug exit codes themselves
  "smoke-friendly-error": "pure",
  "smoke-smart-reminders-engine": "pure",
  "smoke-scroll-restore": "pure",
  "smoke-plain-text": "pure",
  "smoke-markdown-shortcuts": "pure",
  "smoke-meeting-row-details": "pure",
  "smoke-transcript-paragraphs": "pure",
  "smoke-ai-notice-copy": "pure",
  "smoke-interaction-edit": "pure",
  "smoke-inbox-search": "pure",
  "smoke-contact-name-guess": "pure",
  "smoke-names": "pure",
  "smoke-contact-fields": "pure",
  "smoke-granola": "pure",
  "smoke-notion": "pure",
  "smoke-granola-activity": "pglite",
  "smoke-granola-pick": "pglite",
  "smoke-contact-name-sweep": "pglite",
  "smoke-contact-monthly-upkeep": "pglite",
  "smoke-linkedin-refresh": "pglite",
  "smoke-contact-upkeep-queue": "pglite",
  "smoke-linkedin-photo-queue": "pglite",
  "smoke-non-person-participant": "pglite",
  "smoke-onboarding-steps": "pure",
  "smoke-school-name": "pure",
  "smoke-onboarding-examples-cast": "pure",
  "smoke-onboarding-gate": "pure",
  "smoke-onboarding-finish": "pure",
  "smoke-onboarding-copy": "pure",
  "smoke-orbit-art": "pure",
  "smoke-solar-system": "pure",
  "smoke-tour-stops": "pure",
  "smoke-chat-parsers": "pure",
  "smoke-chat-sessions": "pure",
  "smoke-chat-read-files": "pure",
  "smoke-connectivity": "pure",
  "smoke-constellation-industry": "pure",
  "smoke-waitlist-pass-news": "pure",
  "smoke-waitlist-demo-fidelity": "pure",
  "smoke-offline-queue": "pure",
  "smoke-chat-thread-prefetch": "pure",
  "smoke-chat-answer-landed": "pure",
  "smoke-render-stamp-pages": "pure",
  "smoke-no-double-render": "pure",
  "smoke-font-preload": "pure",
  "smoke-oauth-refresh-rejection": "pure",
  "smoke-credits-abort": "pure",
  "smoke-input-helpers": "pure",
  "smoke-oauth-return": "pure",
  "smoke-openrouter-oauth": "pure",
  "smoke-report-error": "pure",
  "smoke-toast-actions": "pure",
  "smoke-corner-clearance": "pure",
  "smoke-cosmo-placement": "pure",
  "smoke-caption-pace": "pure",
  "smoke-say-as": "pure",
  "smoke-cosmo-screen": "pure",
  "smoke-cosmo-pointing": "pure",
  "smoke-cosmo-buddy": "pure",
  "smoke-cosmo-typing": "pure",
  "smoke-confirm-window": "pure",
  "smoke-cosmo-nudge": "pure",
  "smoke-ask-bar-visibility": "pure",
  "smoke-radar-is-on-parity": "pure",
  "smoke-voice-minutes": "pure",
  "smoke-voice-tool-input": "pure",
  "smoke-cosmo-actions": "pure",
  "smoke-timeline-cost": "pure",
  "smoke-tap-targets": "pure",
  "smoke-a11y-patterns": "pure",
  "smoke-page-shell": "pure", // design-drift ratchet against smoke-page-shell.baseline.json (docs/brand.md)
  "smoke-action-user-scope": "pure",
  "smoke-action-no-internal-options": "pure",
  "smoke-action-input-validation": "pure",
  "smoke-ai-json-schemas": "pure",
  "smoke-consume-bucket-args": "pure",
  "smoke-toast-copy": "pure",
  "smoke-toast-dedupe": "pure",
  "smoke-drive-picker-token": "pure",
  "smoke-settle-once": "pure",
  "smoke-vercel-ignore-build": "pure",
  "smoke-admin-gate": "pure",
  "smoke-admin-refresh": "pure",
  "smoke-admin-redaction": "pure",
  "smoke-admin-yc-calculations": "pure",
  "smoke-ai-key-check": "pure",
  "smoke-ai-providers": "pure",
  "smoke-apple-calendar-map": "pure",
  "smoke-provider-exhaustive": "pure",
  "smoke-avatar-blob": "pure",
  "smoke-avatar-encode": "pure",
  "smoke-avatar-schedule": "pure",
  "smoke-avatar-sources": "pure",
  "smoke-avatar-storage": "pure",
  "smoke-avatar-tiers": "pure",
  "smoke-brand-colors": "pure",
  "smoke-backdrop-filter": "pure",
  "smoke-connection-status": "pure",
  "smoke-connect-gates": "pure",
  "smoke-integration-status": "pure",
  "smoke-account-rows": "pure",
  "smoke-connector-oauth": "pure",
  "smoke-google-contacts-map": "pure",
  "smoke-inbound-mail": "pure",
  "smoke-api-connector-routes": "pure",
  "smoke-capture-body-limits": "pure",
  "smoke-capture-planets": "pure",
  "smoke-capture-enrichment": "pure",
  "smoke-capture-review-reducer": "pure",
  "smoke-capture-skipped-phrases": "pure",
  "smoke-reminder-dedupe": "pure",
  "smoke-last-touch": "pure",
  "smoke-capture-draft": "pure",
  "smoke-capture-job-staleness": "pure",
  "smoke-capture-bell-title": "pure",
  "smoke-capture-discard-stale": "pglite",
  "smoke-capture-file-date": "pure",
  "smoke-capture-fanout": "pure",
  "smoke-capture-fanout-hook": "pure",
  "smoke-capture-bins": "pure",
  "smoke-calendar-sources": "pure",
  "smoke-capture-file-drop": "pure",
  "smoke-cadence": "pure",
  "smoke-caldav-client": "pure",
  "smoke-chat-history-groups": "pure",
  "smoke-chat-mentions": "pure",
  "smoke-phase0-primitives": "pure",
  "smoke-honest-reporting": "pure",
  "smoke-settings-export": "pure",
  "smoke-chat-evidence": "pure",
  "smoke-chat-abstention": "pure",
  "smoke-chat-pipeline": "pure",
  "smoke-chat-prompt": "pure",
  "smoke-chat-retrieval": "pure",
  "smoke-user-clock": "pure",
  "smoke-split-meetings": "pure",
  "smoke-chat-route": "pure",
  "smoke-chat-change-copy": "pure",
  "smoke-row-hover": "pure",
  "smoke-chat-directives": "pure",
  "smoke-chat-web-decision": "pure",
  "smoke-chat-limits": "pure",
  "smoke-decisions-gates": "pure",
  "smoke-chat-search-notice": "pure",
  "smoke-chat-steps": "pure",
  "smoke-chat-title": "pure",
  "smoke-stream-drain": "pure",
  "smoke-chat-commands": "pure",
  "smoke-chat-refine": "pure",
  "smoke-message-format": "pure",
  "smoke-draft-times-threads": "pure",
  "smoke-cross-tenant-refs": "pglite",
  "smoke-contact-tags-ownership": "pglite",
  "smoke-tenant-isolation": "pglite", // every id-taking tool and the v1 API, called with another account's ids
  "smoke-extension-auth": "pglite",
  "smoke-resend-signature": "pglite",
  "smoke-cron-gates": "pglite", // every public route has a gate; every cron route answers 401 unauthenticated
  "smoke-token-routes": "pglite",
  // Third-party contracts: real response shapes, errors and malformed bodies, fetch mocked.
  "smoke-contract-gmail": "pure",
  "smoke-contract-microsoft-sync": "pure",
  "smoke-contract-events-cloud": "pure",
  "smoke-contract-oauth-tokens": "pglite",
  "smoke-contract-llm": "pglite",
  // Fixed connector bugs, promoted from the bug tier.
  "smoke-gmail-401-reauth": "pglite",
  "smoke-graph-nextlink-guard": "pure",
  "smoke-graph-sync-resilience": "pure",
  "smoke-cloud-notes-dead-cursor": "pglite",
  // Fixed billing, export and AI bugs, promoted from the bug tier.
  "smoke-stripe-revocation-regrant": "pglite",
  "smoke-stripe-deleted-account-resurrect": "pglite",
  "smoke-credit-period-overflow": "pglite",
  "smoke-admin-export-formula": "pglite",
  "smoke-relationship-trivial-excerpt": "pglite",
  "smoke-llm-truncated-json": "pglite",
  // Fixed contact bugs, promoted from the bug tier.
  "smoke-merge-children": "pglite",
  "smoke-merge-email-sends": "pglite",
  "smoke-merge-radar-opportunities": "pglite",
  "smoke-contact-delete-ghost-suggestion": "pglite",
  "smoke-linkedin-slug": "pglite",
  // Contacts, exports, billing and AI validation.
  "smoke-merge-coverage": "pglite", // every FK and id column pointing at contacts is handled by merge, or named as a gap
  "smoke-data-export-isolation": "pglite",
  "smoke-relationship-malformed": "pglite",
  "smoke-billing-helpers": "pure",
  "smoke-credit-ledger-pure": "pure",
  "smoke-draft-follow-up-result": "pglite",
  "smoke-relationship-schema": "pglite",
  "smoke-ai-guardrails": "pglite",
  "smoke-ai-guardrails-db": "pglite",
  "smoke-sentry-scrub": "pure",
  "smoke-origin-checks": "pure",
  "smoke-chat-send": "pglite",
  "smoke-chat-versions": "pglite",
  "smoke-draft-prompts": "pglite",
  "smoke-writing-instructions": "pglite",
  "smoke-writing-style-profile": "pglite",
  "smoke-draft-edits": "pglite",
  "smoke-own-words": "pglite",
  "smoke-draft-examples": "pglite",
  "smoke-chat-stream": "pure",
  "smoke-chat-attachments": "pure",
  "smoke-chat-export": "pure",
  "smoke-chat-modes": "pure",
  "smoke-chat-queue": "pure",
  "smoke-chat-turn-resume": "pure",
  "smoke-chat-suggestions": "pure",
  "smoke-clerk-free-site": "pure",
  "smoke-clerk-session-hint": "pure",
  "smoke-closeness": "pure",
  "smoke-command-palette": "pure",
  "smoke-command-palette-coverage": "pure",
  "smoke-nav-parity": "pure",
  "smoke-ux-copy": "pure",
  "smoke-guess-gender": "pure",
  "smoke-single-flight": "pure",
  "smoke-reminder-phrase": "pure",
  "smoke-reminder-due-bucket": "pure",
  "smoke-triage-keys": "pure",
  "smoke-event-canonical-url": "pure",
  "smoke-event-connectors": "pure",
  "smoke-event-discovery": "pure",
  "smoke-event-relevance": "pure",
  "smoke-radar-score": "pure",
  "smoke-radar-invites-slots": "pure",
  "smoke-radar-verify": "pure",
  "smoke-radar-run-progress": "pure",
  "smoke-radar-email-score": "pure",
  "smoke-event-parse": "pure",
  "smoke-event-resync": "pure",
  "smoke-event-theme": "pure",
  "smoke-event-url-guard": "pure",
  "smoke-web-read-page": "pure",
  "smoke-event-wall-clock": "pure",
  "smoke-events-page": "pure",
  "smoke-event-linkedin-finder": "pure",
  "smoke-event-professional-filter": "pure",
  "smoke-event-recommendations": "pure",
  "smoke-closeness-materialized": "pure",
  "smoke-comet-cap": "pure",
  "smoke-constellation-eligibility": "pure",
  "smoke-constellation-match": "pure",
  "smoke-contact-profile-format": "pure",
  "smoke-contacts-file": "pure",
  "smoke-disconnect-categories": "pure",
  "smoke-provider-themes": "pure",
  "smoke-setup-progress": "pure",
  "smoke-dashboard-search": "pure",
  "smoke-date-commitments": "pure",
  "smoke-deepgram-params": "pure",
  "smoke-speaker-map": "pure",
  "smoke-dev-logging": "pure",
  "smoke-dictation": "pure",
  "smoke-dictation-deepgram": "pure",
  "smoke-duplicate-index": "pure",
  "smoke-earth-camera": "pure",
  "smoke-embedding-cache": "pure",
  "smoke-embedding-batches": "pure",
  "smoke-no-db-transaction": "pure",
  "smoke-env": "pure",
  "smoke-env-documented": "pure",
  "smoke-vercelignore-reach": "pure",
  "smoke-embedding-rate-limit-backoff": "pure",
  "smoke-provider-keys-stripped": "pure",
  "smoke-fast-model": "pure",
  "smoke-ai-operations": "pure",
  "smoke-ai-request-options": "pure",
  "smoke-eval-ai-score": "pure",
  "smoke-feedback-image": "pure",
  "smoke-feedback-dock": "pure",
  "smoke-feedback-triage": "pure",
  "smoke-follow-up-cadence": "pure",
  "smoke-gmail-batch": "pure",
  "smoke-email-recipients": "pure",
  "smoke-email-mime": "pure",
  "smoke-email-actions": "pure",
  "smoke-email-no-resend": "pure",
  "smoke-compose-draft": "pure",
  "smoke-composer-rules": "pure",
  "smoke-graph-canvas": "pure",
  "smoke-constellation-modules": "pure",
  "smoke-constellation-open-report": "pure",
  "smoke-hash-stream": "pure",
  "smoke-sky-layout": "pure",
  "smoke-graph-family-seating": "pure",
  "smoke-graph-intro": "pure",
  "smoke-graph-layout": "pure",
  "smoke-google-fetch": "pure",
  "smoke-google-scopes": "pure",
  "smoke-microsoft-scopes": "pure",
  "smoke-google-calendar-map": "pure",
  "smoke-outlook-calendar-map": "pure",
  "smoke-recurrence": "pure",
  "smoke-graph-scope": "pure",
  "smoke-graph-wire": "pure",
  "smoke-graph-scope-label": "pure",
  "smoke-ics-feed": "pure",
  "smoke-icon-button-names": "pure",
  "smoke-chat-handoff": "pure",
  "smoke-import-detect": "pure",
  "smoke-linkedin-export-extras": "pure",
  "smoke-linkedin-you": "pure",
  "smoke-linkedin-export-card": "pure",
  "smoke-focus-fit": "pure",
  "smoke-import-rank": "pure",
  "smoke-import-errors": "pure",
  "smoke-import-size-guard": "pure",
  "smoke-import-history-render": "pure",
  "smoke-import-sources": "pure",
  "smoke-import-queue": "pure",
  "smoke-import-progress-card": "pure",
  "smoke-drive-reminder-rules": "pure",
  "smoke-drive-triage": "pure",
  "smoke-cloud-notes-detect": "pure",
  "smoke-cloud-files-preview": "pure",
  "smoke-drive-client": "pure",
  "smoke-import-provenance": "pure",
  "smoke-import-finish": "pure",
  "smoke-finish-scene-geometry": "pure",
  "smoke-linkedin-slug-guard": "pglite",
  "smoke-shared-avatars": "pglite",
  "smoke-shared-avatar-reads": "pglite",
  "smoke-shared-avatar-writes": "pglite",
  "smoke-shared-avatar-upkeep": "pglite",
  "smoke-shared-avatar-takedown": "pglite",
  "smoke-email-avatars": "pglite",
  "smoke-legal-pages": "pure",
  "smoke-landing-anchors": "pure",
  "smoke-landing-cards": "pure",
  "smoke-about-you": "pure",
  "smoke-about-you-draft": "pure",
  "smoke-org-suggest": "pure",
  "smoke-linkedin-paste": "pure",
  "smoke-locked-participant": "pure",
  "smoke-log-hygiene": "pure",
  "smoke-marketing-footer": "pure",
  "smoke-mention-picks": "pure",
  "smoke-mention-resolution": "pure",
  "smoke-note-parse-schema": "pure",
  "smoke-note-window": "pure",
  "smoke-memory-chunks": "pure",
  "smoke-tool-loop": "pure",
  "smoke-tool-stream-driver": "pure",
  "smoke-ops-alerts": "pure",
  "smoke-outreach-sender": "pure",
  "smoke-parsers": "pure",
  "smoke-public-routes": "pure",
  "smoke-recruiter-query": "pure",
  "smoke-recruiter-scan": "pure",
  "smoke-recruiter-triage": "pure",
  "smoke-email-intel-consent": "pure",
  "smoke-email-intel-messages": "pure",
  "smoke-email-intel-extract": "pure",
  "smoke-email-intel-relevance": "pure",
  "smoke-email-intel-inbox-pick": "pure",
  "smoke-email-intel-inbox-ui": "pure",
  "smoke-email-intel-search-chunk": "pure",
  "smoke-email-intel-triage": "pure",
  "smoke-relationship-health": "pure",
  "smoke-relative-date": "pure",
  "smoke-reveal-reduced-motion": "pure",
  "smoke-landing-intro": "pure",
  "smoke-scan-image": "pure",
  "smoke-scan-reorder": "pure",
  "smoke-scale-schema": "pure", // own in-memory PGlite
  "smoke-schedules": "pure",
  "smoke-schema-ddl": "pure",
  "smoke-security-headers": "pure",
  "smoke-waitlist-host": "pure",
  "smoke-site-invite-email": "pure",
  "smoke-speech-limits": "pure",
  "smoke-speech-usage-tag": "pure",
  "smoke-stripe-ordering": "pure",
  "smoke-stripe-revocation": "pure",
  "smoke-settings-layout": "pure",
  "smoke-sky-figures": "pure",
  "smoke-timeline-vocabulary": "pure",
  "smoke-twilio-opt-out": "pure",
  "smoke-webhook-signing": "pure",
  "smoke-warp-chrono": "pure",
  "smoke-voice-recording": "pure",
  "smoke-meeting-chunking": "pure",
  "smoke-meeting-chunk-errors": "pure",
  "smoke-meeting-digest": "pure",
  "smoke-meeting-calendar": "pure",
  "smoke-meeting-nudge": "pure",
  "smoke-meeting-upload-queue": "pure",
  "smoke-meeting-live-coverage": "pure",
  "smoke-pcm-worklet": "pure",
  "smoke-outreach-email": "pure",
  "smoke-vocabulary-terms": "pure",
  "smoke-warp-journeys": "pure",
  // pglite ----------------------------------------------------------------------------
  "smoke-contact-create-race": "pglite",
  "smoke-mcp-body-cap": "pglite",
  "smoke-account-alerts": "pglite",
  "smoke-import-history": "pglite",
  "smoke-account-deletion": "pglite",
  "smoke-money-correctness": "pglite",
  "smoke-ai-access": "pglite",
  "smoke-jev-client": "pglite",
  "smoke-jev-recruiter-scan": "pglite",
  "smoke-decision-engine": "pglite",
  "smoke-decisions-contacts": "pglite",
  "smoke-decisions-capture": "pglite",
  "smoke-ai-result-cache": "pglite",
  "smoke-ai-shared-prefix": "pglite",
  "smoke-ai-batch": "pglite",
  "smoke-ai-finish": "pglite",
  "smoke-embedding-space": "pglite",
  "smoke-outreach-batch": "pglite",
  "smoke-capture-detail-match": "pglite",
  "smoke-ai-structured": "pglite",
  "smoke-tool-driver-cache": "pglite",
  "smoke-recruiter-scan-batch": "pglite",
  "smoke-api-keys": "pglite",
  "smoke-api-routes": "pglite",
  "smoke-api-connector-routes-live": "pglite",
  "smoke-apollo-hosted-budget": "pglite",
  "smoke-apple-actions": "pglite",
  "smoke-server-graph": "pure",
  "smoke-site-css-sources": "pure",
  "smoke-admin-redirects": "pure",
  "smoke-action-items": "pglite",
  "smoke-admin": "pglite",
  "smoke-app-pulse": "pglite",
  "smoke-admin-actions": "pglite",
  "smoke-admin-yc-render": "pglite",
  "smoke-admin-export": "pglite",
  "smoke-admin-aggregates": "pglite",
  "smoke-admin-render": "pglite",
  "smoke-admin-roster": "pglite",
  "smoke-admin-unmasked": "pglite",
  "smoke-awaiting-reply": "pglite",
  "smoke-avatar-inline": "pglite",
  "smoke-avatar-migration": "pglite",
  "smoke-avatar-source-budget": "pglite",
  "smoke-broadcasts": "pglite",
  "smoke-chat-context": "pglite",
  "smoke-chat-lanes": "pglite",
  "smoke-chat-citations": "pglite",
  "smoke-chat-actions": "pglite",
  "smoke-chat-legacy-proposals": "pglite",
  "smoke-chat-writes": "pglite",
  "smoke-chat-auto-apply": "pglite",
  "smoke-calendar-write": "pglite",
  "smoke-chat-writes-features": "pglite",
  "smoke-chat-persist": "pglite",
  "smoke-chat-threads": "pglite",
  "smoke-chat-memory": "pglite",
  "smoke-chat-draft-save": "pglite",
  "smoke-chat-draft-block": "pglite",
  "smoke-chat-photos": "pglite",
  "smoke-clear-api-key": "pglite",
  "smoke-connector-registry": "pglite", // imports entitlements + rate-limit, which reach @/db
  "smoke-integration-statuses": "pglite", // drives getIntegrationStatuses against real rows
  "smoke-connector-claim": "pglite",
  "smoke-connector-outbox": "pglite",
  "smoke-email-provider-gmail": "pglite",
  "smoke-email-provider-outlook": "pglite",
  "smoke-email-sender": "pglite",
  "smoke-email-attachments": "pglite",
  "smoke-schedule-presets": "pure",
  "smoke-email-reply-targets": "pglite",
  "smoke-email-schedule": "pglite",
  "smoke-email-contacts": "pglite",
  "smoke-email-sends": "pglite",
  "smoke-email-origins": "pglite",
  "smoke-email-signature": "pglite",
  "smoke-email-compose": "pglite",
  "smoke-compose-revise": "pglite",
  "smoke-connector-sync-pass": "pglite",
  "smoke-scan-handoff": "pglite",
  "smoke-capture-jobs": "pglite",
  "smoke-capture-event-link": "pglite",
  "smoke-capture-merge-target": "pure",
  "smoke-capture-reminder-count": "pglite",
  "smoke-capture-job-stall": "pglite",
  "smoke-capture-queue": "pglite",
  "smoke-ignored-people": "pglite",
  "smoke-contact-delete": "pglite",
  "smoke-contact-brief": "pglite",
  "smoke-brief-ai-refusal": "pglite",
  "smoke-knowledge-people": "pglite",
  "smoke-knowledge-timeline": "pglite",
  "smoke-contact-form-limit": "pglite",
  "smoke-contact-merge": "pglite",
  "smoke-relationship-merge": "pglite",
  "smoke-contact-resolve": "pglite",
  "smoke-names-write-paths": "pglite",
  "smoke-contact-fields-db": "pglite",
  "smoke-contact-matching": "pglite",
  "smoke-contact-changes": "pglite",
  "smoke-export-facts": "pglite",
  "smoke-profile-match": "pglite",
  "smoke-address-book-signals": "pglite",
  "smoke-contact-signature": "pglite",
  "smoke-demo-signin-message": "pure",
  "smoke-demo-data": "pglite",
  "smoke-linkedin-reminder": "pglite",
  "smoke-linkedin-settings": "pglite",
  "smoke-google-settings": "pglite",
  "smoke-microsoft-settings": "pglite",
  "smoke-credits-intro": "pglite",
  "smoke-onboarding-examples": "pglite",
  "smoke-demo-workspace": "pglite",
  "smoke-duplicate-review": "pglite",
  "smoke-event-companies": "pglite",
  "smoke-event-discovery-store": "pglite",
  "smoke-contacts-last-touch": "pglite",
  "smoke-contacts-school-filter": "pglite",
  "smoke-email-activity": "pglite",
  "smoke-event-roster": "pglite",
  "smoke-fact-lists": "pglite",
  "smoke-job-changes": "pglite",
  "smoke-keep-in-touch": "pglite",
  "smoke-knowledge": "pglite",
  "smoke-constellation-admin": "pglite",
  "smoke-site-access": "pglite",
  "smoke-invite-ledger": "pglite",
  "smoke-attribution-chain": "pglite",
  "smoke-metrics-rollup": "pglite", // metrics_daily: idempotent, agrees with direct counts
  "smoke-tracking-events": "pglite", // v187: vitals, client event kind, last touch, Resend engagement, search sampling
  "smoke-account-kind": "pglite",
  "smoke-constellation-payload-leak": "pglite",
  "smoke-constellation-pin": "pglite",
  "smoke-constellation-signals": "pglite",
  "smoke-contact-profile": "pglite",
  "smoke-work-history-research": "pglite",
  "smoke-web-research": "pglite",
  "smoke-about-you-save": "pglite",
  "smoke-people-to-meet": "pglite",
  "smoke-people-to-meet-gate": "pure",
  "smoke-discovery-engine": "pure",
  "smoke-contacts-sort-key": "pglite",
  "smoke-capture-review-quality": "pglite",
  "smoke-work-history-sweep": "pglite",
  "smoke-email-intel-store": "pglite",
  "smoke-email-intel-claims": "pglite",
  "smoke-email-intel-extractor": "pglite",
  "smoke-email-intel-route": "pglite",
  "smoke-email-intel-resolve": "pglite",
  "smoke-email-intel-rank": "pglite",
  "smoke-email-intel-inbox-load": "pglite",
  "smoke-email-intel-inbox-add": "pglite",
  "smoke-email-intel-search-index": "pglite",
  "smoke-email-intel-search-chat": "pglite",
  "smoke-email-intel-sweep": "pglite",
  "smoke-contact-search-rank": "pglite",
  "smoke-contacts-search-paging": "pglite",
  "smoke-contacts-page": "pglite", // own in-memory PGlite, but imports the DDL from ../src/db
  "smoke-reminders-page": "pglite", // same shape as smoke-contacts-page
  "smoke-reminder-list-style": "pglite",
  "smoke-csp-report": "pglite",
  "smoke-embedding-backfill": "pglite",
  "smoke-embedding-writes": "pglite",
  "smoke-entitlements": "pglite",
  "smoke-gmail-scan-abort": "pglite",
  "smoke-outlook-scan": "pglite",
  "smoke-outlook-disconnect-purge": "pglite",
  "smoke-disconnect-cleanup": "pglite",
  "smoke-gmail-scope-storage": "pglite",
  "smoke-outlook-scope-storage": "pglite",
  "smoke-admin-health": "pglite",
  "smoke-health-token": "pglite",
  "smoke-health": "pglite",
  "smoke-hybrid-search": "pglite",
  "smoke-chat-import-engine": "pglite",
  "smoke-chat-import-actions": "pglite",
  "smoke-import-engine": "pglite",
  "smoke-import-revert": "pglite",
  "smoke-import-row-staging": "pglite",
  "smoke-linkedin-connections-chunked": "pglite",
  "smoke-touch-counts": "pglite",
  "smoke-constellation-version": "pglite",
  "smoke-met-contact": "pglite",
  "smoke-capture-upload-parts": "pglite",
  "smoke-import-people": "pglite",
  "smoke-drive-import": "pglite",
  "smoke-cloud-notes-scan": "pglite",
  "smoke-import-stall": "pglite",
  "smoke-import-undo": "pglite",
  "smoke-ingest-events": "pglite",
  "smoke-ingest-people": "pglite",
  "smoke-sync-kick": "pure",
  "smoke-microsoft-contacts": "pure",
  "smoke-sync-contact-cap": "pure",
  "smoke-integration-suggestions": "pure",
  "smoke-sync-progress": "pglite", // the module imports @/db for its query half
  "smoke-import-resumption-auth": "pglite",
  "smoke-instrumentation": "pglite",
  "smoke-instrumentation-streams": "pglite",
  "smoke-interest-list-admin": "pglite",
  "smoke-interest-list-join": "pglite",
  "smoke-waitlist-analytics": "pglite",
  "smoke-interest-list-page": "pglite",
  "smoke-interest-ticket-image": "pglite",
  "smoke-waitlist-copy": "pglite",
  "smoke-waitlist-position": "pglite",
  "smoke-waitlist-poll": "pglite",
  "smoke-internal-auth": "pglite", // imports route handlers that reach @/db
  "smoke-launch-p2-schema": "pglite",
  "smoke-polish-migrations": "pglite",
  "smoke-ai-derived-interactions": "pglite",
  "smoke-calendar-feed-token": "pglite",
  "smoke-calendar-subscription-sync": "pglite",
  "smoke-calendar-source-rows": "pglite",
  "smoke-housekeeping-sweeps": "pglite",
  "smoke-crypto-rotation": "pglite",
  "smoke-usage-prune": "pglite",
  "smoke-export-limit": "pglite",
  "smoke-linkedin-direction": "pglite",
  "smoke-relationship-pending": "pglite",
  "smoke-relationship-gather": "pure",
  "smoke-relationship-extract": "pure",
  "smoke-relationship-validate": "pure",
  "smoke-relationship-rules": "pure",
  "smoke-relationship-apply": "pglite",
  "smoke-relationship-runner": "pglite",
  "smoke-relationship-origin-pass": "pglite",
  "smoke-deep-read-catch-up": "pglite",
  "smoke-relationship-context": "pglite",
  "smoke-linkedin-timeline-backfill": "pglite",
  "smoke-interaction-delete": "pglite",
  "smoke-mcp-server": "pglite",
  "smoke-mcp-claude-chatgpt": "pglite",
  "smoke-behavior-golden": "pglite",
  "smoke-action-malformed-input": "pglite",
  "smoke-action-input-contacts": "pglite",
  "smoke-action-input-reminders": "pglite",
  "smoke-action-input-events-settings-radar": "pglite",
  "smoke-action-input-outreach": "pglite",
  "smoke-action-input-imports-capture": "pglite",
  "smoke-action-input-connectors": "pglite",
  "smoke-action-input-public-account": "pglite",
  "smoke-action-input-sending": "pglite",
  "smoke-action-input-misc": "pglite",
  "smoke-action-input-admin": "pglite",
  "smoke-action-input-admin-misc": "pglite",
  "smoke-due-follow-ups-parity": "pglite",
  "smoke-avatar-backfill-route": "pglite",
  "smoke-avatar-route-cache": "pglite",
  "smoke-poll-routes": "pglite",
  "smoke-latency-depth": "pglite",
  "smoke-avatar-sql-classify": "pglite",
  "smoke-avatar-upgrade": "pglite",
  "smoke-related-sql-lower": "pglite",
  "smoke-chat-lookup-tools": "pglite",
  "smoke-calendar-events": "pglite",
  "smoke-chat-calendar": "pglite",
  "smoke-chat-cards": "pglite",
  "smoke-chat-prefetch": "pglite",
  "smoke-calendar-reminders": "pglite",
  "smoke-meeting-calendar-context": "pglite",
  "smoke-meeting-prep": "pglite",
  "smoke-extension-event-roster": "pglite",
  "smoke-extension-log-connections": "pglite",
  "smoke-extension-telemetry": "pglite",
  "smoke-tool-registry": "pglite",
  "smoke-memory-search": "pglite",
  "smoke-memory-embedding": "pglite",
  "smoke-chat-agent-loop": "pglite",
  "smoke-chat-feature-tools": "pglite",
  "smoke-chat-answer-deadline": "pglite",
  "smoke-eval-research-task": "pglite",
  "smoke-eval-radar-editor-task": "pglite",
  "smoke-agent-sends": "pglite",
  "smoke-dashboard-aggregates": "pglite",
  "smoke-due-counts": "pglite",
  "smoke-dashboard-parity": "pglite",
  "smoke-graph-parity": "pglite",
  "smoke-migration-guards": "pglite", // the pure half is here too: both guards belong in one place
  "smoke-outreach-guards": "pglite",
  "smoke-implied-steps": "pure",
  "smoke-job-feed-parse": "pure",
  "smoke-job-company-match": "pure",
  "smoke-job-feed-fetch": "pure",
  "smoke-job-feed-sweep": "pglite",
  "smoke-radar-run": "pglite",
  "smoke-radar-analyst-batch": "pglite",
  "smoke-radar-lifecycle": "pglite",
  "smoke-radar-follow-up": "pglite",
  "smoke-radar-connect": "pglite",
  "smoke-radar-people-check": "pglite",
  "smoke-radar-opportunities": "pglite",
  "smoke-radar-page": "pglite",
  "smoke-radar-reach": "pglite",
  "smoke-radar-scan": "pglite",
  "smoke-radar-activation": "pglite",
  "smoke-radar-discovery-cleanup": "pglite",
  "smoke-radar-email-signals": "pglite",
  "smoke-radar-email-run": "pglite",
  "smoke-radar-email-accept": "pglite",
  "smoke-radar-email-text": "pglite",
  "smoke-radar-metrics": "pglite",
  "smoke-radar-digest": "pglite",
  "smoke-radar-v2": "pglite",
  // The audit's stress proofs (stress-tests/) under STRESS_STRICT, where a confirmed BUG fails.
  "smoke-stress-input-extremes": "pglite",
  "smoke-stress-concurrency-races": "pglite",
  "smoke-stress-resilience-repros": "pglite",
  "smoke-stress-recurrence-edge": "pure",
  "smoke-stress-net-guard-edge": "pure",
  "smoke-security-lint": "pure",
  "smoke-unsubscribe-guard": "pglite",
  "smoke-contact-job-matches": "pglite",
  "smoke-opportunity-extract": "pure",
  "smoke-opportunity-taxonomy": "pure",
  "smoke-interaction-detail": "pglite",
  "smoke-note-batch": "pglite",
  "smoke-merge-closeness": "pglite",
  "smoke-opportunities": "pglite",
  "smoke-capture-history": "pglite",
  "smoke-capture-duplicate-upload": "pglite",
  "smoke-linkedin-you-db": "pglite",
  "smoke-import-files": "pglite",
  "smoke-linkedin-signals": "pglite",
  "smoke-org-brand-colors": "pglite",
  "smoke-meeting-sessions": "pglite",
  "smoke-message-reading-switch": "pglite",
  "smoke-meetings-list": "pglite",
  "smoke-meeting-gate": "pglite",
  "smoke-ops-snapshot": "pglite",
  "smoke-no-silent-data-loss": "pglite",
  "smoke-ops-sweep": "pglite",
  "smoke-admin-analytics": "pglite",
  "smoke-product-events": "pglite",
  "smoke-activity-definitions": "pglite",
  "smoke-product-alerts": "pglite",
  "smoke-surveys": "pglite",
  "smoke-weekly-digest": "pglite",
  "smoke-admin-product-pages": "pglite",
  "smoke-holdout": "pure",
  "smoke-analytics-retention": "pglite",
  "smoke-billing-reconcile": "pure",
  "smoke-activation-events": "pglite",
  "smoke-gate-coverage": "pglite",
  "smoke-admin-feature-adoption": "pglite",
  "smoke-page-load-timing": "pglite",
  "smoke-contact-closeness": "pglite",
  "smoke-closeness-lease": "pglite",
  "smoke-growth-trends": "pglite",
  "smoke-page-budgets": "pglite",
  "smoke-pgvector-local": "pglite",
  "smoke-plan-card-copy": "pure",
  "smoke-free-ai-copy": "pure",
  "smoke-plan-downgrade": "pure",
  "smoke-social-links": "pure",
  "smoke-plan-upgrade-claim": "pglite",
  "smoke-presence": "pglite",
  "smoke-follow-up-actions": "pglite",
  "smoke-token-refresh": "pglite",
  "smoke-toast-undo": "pglite",
  "smoke-reminders-snooze-backlog": "pglite",
  "smoke-feedback-admin": "pglite",
  "smoke-feedback-submit": "pglite",
  "smoke-feedback-thread": "pglite",
  "smoke-provider-connections": "pglite",
  "smoke-provider-status": "pglite",
  "smoke-purge": "pglite",
  "smoke-purge-selective": "pglite",
  "smoke-purge-resume": "pglite",
  "smoke-delete-partial": "pglite",
  "smoke-data-export": "pglite",
  "smoke-clerk-orphan-sweep": "pglite",
  "smoke-oauth-revoke": "pglite",
  "smoke-avatar-cleanup": "pglite",
  "smoke-preserved-settings": "pglite",
  "smoke-terms-acceptance": "pglite",
  "smoke-delete-my-account": "pglite",
  "smoke-rate-limit": "pglite",
  "smoke-like-escaping": "pglite",
  "smoke-route-errors": "pglite",
  "smoke-recruiter-sharing": "pglite",
  "smoke-recruiter-pii": "pglite",
  "smoke-recruiter-redesign": "pglite",
  "smoke-recruiting-board": "pglite",
  "smoke-resend-rejection": "pglite",
  "smoke-schema-bootstrap": "pglite",
  "smoke-schema-fingerprint": "pglite",
  "smoke-related-contacts-scale": "pglite",
  "smoke-related-contacts-parity": "pglite",
  "smoke-sender-profile": "pglite",
  "smoke-contact-profile-reads": "pglite",
  "smoke-batched-writes": "pglite",
  "smoke-grouped-sweep-writes": "pglite",
  "smoke-bounded-reads": "pglite",
  "smoke-schema-upgrade": "pglite",
  "smoke-connector-connections": "pglite",
  "smoke-speech-quota": "pglite",
  "smoke-speech-credit": "pglite",
  "smoke-stripe-unattributed": "pglite",
  "smoke-stripe-webhook": "pglite",
  "smoke-pricing-v2-billing": "pglite",
  "smoke-credits": "pglite",
  "smoke-plan-enforcement": "pglite",
  "smoke-admin-lifetime": "pglite",
  "smoke-admin-credits": "pglite",
  "smoke-admin-usage": "pglite",
  "smoke-credit-notices": "pglite",
  "smoke-tier-contrast": "pure",
  "smoke-billing-portal": "pglite",
  "smoke-subscription-management": "pglite",
  "smoke-checkout-confirm": "pglite",
  "smoke-stripe-dedupe": "pglite",
  "smoke-surface-visibility": "pglite",
  "smoke-plan-copy": "pglite", // plan copy, comparison, denials and credit emails follow the effective plan table
  "smoke-plan-rules": "pglite", // runtime plan rules: row format, effective config, widen/narrow, limits, page lock
  "smoke-sync-concurrency": "pglite",
  "smoke-sync-scheduler": "pglite",
  "smoke-google-contacts-sync": "pglite",
  "smoke-inbound-mail-log": "pglite",
  "smoke-sync-columns": "pglite",
  "smoke-trigram-search": "pglite",
  "smoke-transcription-vocabulary": "pglite",
  "smoke-usage-events": "pglite",
  "smoke-usage-summary": "pglite",
  "smoke-user-settings-race": "pglite",
  "smoke-warm-paths": "pglite",
  "smoke-webhook-guard": "pglite",
  "smoke-webhook-delivery": "pglite",
  "smoke-write-path": "pglite",
  // manual ----------------------------------------------------------------------------
  "smoke-import-perf": "manual", // wall-clock budgets; run by hand or nightly
  "smoke-stripe-testclock": "manual", // Stripe sandbox + test clocks; several minutes
  // bug: documented defects, expected to fail (see the header) ---------------------------
};

const TIMEOUT_MS: Partial<Record<string, number>> = {
  "smoke-page-budgets": 5 * 60_000,
  "smoke-import-engine": 5 * 60_000,
  "smoke-drive-import": 3 * 60_000,
  "smoke-import-undo": 3 * 60_000,
};
const DEFAULT_TIMEOUT_MS = 3 * 60_000;

const PREAMBLE_IMPORT = /import\s+"\.\/smoke\/_env"/;
const RAW_DOTENV = /config\(\s*\{\s*path:\s*"\.env\.local"\s*\}\s*\)/;
const DB_IMPORT = /from\s+"\.\.\/src\/db(\/index)?"/;

function scriptsOnDisk(): string[] {
  return readdirSync("scripts")
    .filter((f) => /^smoke-.*\.ts$/.test(f))
    .map((f) => f.replace(/\.ts$/, ""))
    .sort();
}

/** The structural guard. Returns problems; empty means safe. */
function check(): string[] {
  const problems: string[] = [];
  const onDisk = scriptsOnDisk();
  for (const name of onDisk) {
    if (!(name in MANIFEST)) problems.push(`${name}: not in the manifest in scripts/run-smoke.ts — assign it a tier`);
  }
  for (const name of Object.keys(MANIFEST)) {
    if (!onDisk.includes(name)) problems.push(`${name}: in the manifest but not on disk`);
  }
  for (const name of onDisk) {
    const src = readFileSync(join("scripts", `${name}.ts`), "utf8");
    const tier = MANIFEST[name];
    const hasPreamble = PREAMBLE_IMPORT.test(src);
    if (RAW_DOTENV.test(src)) {
      problems.push(`${name}: loads .env.local directly — import "./smoke/_env" instead, which also forces PGlite`);
    }
    if ((tier === "pglite" || tier === "manual") && !hasPreamble) {
      problems.push(`${name}: ${tier} tier must start with import "./smoke/_env"`);
    }
    if (tier === "pure" && DB_IMPORT.test(src)) {
      problems.push(`${name}: pure tier imports ../src/db — move it to the pglite tier`);
    }
    if (tier === "bug" && DB_IMPORT.test(src) && !hasPreamble) {
      problems.push(`${name}: bug tier touches the database, so it must start with import "./smoke/_env"`);
    }
    if ((tier === "bug") !== name.startsWith("smoke-bug-")) {
      problems.push(`${name}: the bug tier is exactly the smoke-bug-*.ts scripts`);
    }
  }
  return problems;
}

/**
 * Seconds each script took on a CI runner, from one whole-suite run's summary table. Only the
 * shard split reads it, so a stale or missing entry costs balance, never coverage. Refresh it
 * when the split drifts: run the suite in CI and copy each `ok  smoke-x  12.3s` row.
 */
const TIMINGS: Record<string, number> = existsSync(join("scripts", "smoke-timings.json"))
  ? JSON.parse(readFileSync(join("scripts", "smoke-timings.json"), "utf8"))
  : {};
const UNTIMED_SECONDS = 1; // a new script, until the table is refreshed

/**
 * This shard's scripts, in manifest order. Longest script first, each onto the shard with the
 * least time so far (the classic greedy split), so the slowest shard ends within one script of
 * the average. Every shard runs this on the same inputs and so agrees on the whole partition,
 * which is what makes the shards cover each script exactly once. With no timings at all every
 * script weighs the same and it falls back to an even count.
 */
function shardOf(names: string[], total: number, index: number): string[] {
  const load = Array<number>(total).fill(0);
  const mine = new Set<string>();
  const byWeight = names
    .map((name, i) => ({ name, i, seconds: TIMINGS[name] ?? UNTIMED_SECONDS }))
    .sort((a, b) => b.seconds - a.seconds || a.i - b.i);
  for (const { name, seconds } of byWeight) {
    const lightest = load.indexOf(Math.min(...load));
    load[lightest] += seconds;
    if (lightest === index - 1) mine.add(name);
  }
  return names.filter((name) => mine.has(name));
}

function main() {
  const args = process.argv.slice(2);
  const ci = args.includes("--ci");
  const bugs = args.includes("--bugs");
  const checkOnly = args.includes("--check");
  const onlyIdx = args.indexOf("--only");
  const only = onlyIdx >= 0 ? args.slice(onlyIdx + 1).filter((a) => !a.startsWith("--")) : null;
  const listOnly = args.includes("--list");
  const shardIdx = args.indexOf("--shard");
  let shard: { index: number; total: number } | null = null;
  if (shardIdx >= 0) {
    const m = /^(\d+)\/(\d+)$/.exec(args[shardIdx + 1] ?? "");
    const index = m ? Number(m[1]) : 0;
    const total = m ? Number(m[2]) : 0;
    if (!m || index < 1 || index > total) {
      console.error("run-smoke: --shard takes i/n with 1 <= i <= n, for example --shard 2/4.");
      process.exit(2);
    }
    shard = { index, total };
  }

  const problems = check();
  if (problems.length > 0) {
    console.error("run-smoke: refusing to run — the suite is not safe as laid out:\n");
    for (const p of problems) console.error(`  ✗ ${p}`);
    process.exit(2);
  }
  console.log(`run-smoke: manifest covers ${Object.keys(MANIFEST).length} scripts; structure ok.`);
  if (checkOnly) process.exit(0);

  const everyScript = Object.entries(MANIFEST)
    .filter(([name, tier]) =>
      only ? only.includes(name) : bugs ? tier === "bug" : ci ? tier !== "manual" && tier !== "bug" : tier !== "bug"
    )
    .map(([name]) => name);
  const selected = shard ? shardOf(everyScript, shard.total, shard.index) : everyScript;
  if (shard) console.log(`run-smoke: shard ${shard.index}/${shard.total} — ${selected.length} scripts.`);
  if (listOnly) {
    console.log(selected.join("\n"));
    process.exit(0);
  }

  // One throwaway PGlite directory for the whole run: the DDL bootstraps once.
  const pgliteDir = mkdtempSync(join(tmpdir(), "orbit-smoke-run-"));
  const env: NodeJS.ProcessEnv = { ...process.env, ORBIT_PGLITE_DIR: pgliteDir, FORCE_COLOR: "0" };
  delete env.DATABASE_URL; // belt and braces; the preamble does this too
  // Hermetic runs (see scripts/smoke/hermetic.mjs): DNS is answered locally, because the SSRF
  // guard resolves hosts even under a stubbed fetch, and the real fetch refuses anything but
  // loopback, so a missed stub fails at once instead of reaching a live service. NODE_OPTIONS
  // rather than an argv flag because tsx runs the script in a child process of its own.
  const hermetic = pathToFileURL(join(process.cwd(), "scripts", "smoke", "hermetic.mjs")).href;
  env.NODE_OPTIONS = [env.NODE_OPTIONS, `--import ${hermetic}`].filter(Boolean).join(" ");

  // The CLI entry point rather than the `.bin` shim.
  //
  // On Windows the shim comes in three flavours and none of them spawns: `.bin/tsx` is a shell
  // script for Git Bash, which `spawnSync` cannot execute, and `.bin/tsx.cmd` is refused with
  // EINVAL because Node stopped spawning batch files without an explicit shell. Both fail with
  // `status: null` and no error text, which this runner's summary rendered as every script
  // failing in 0.0s — so the whole suite looked broken on Windows while each script passed
  // when run by hand.
  //
  // Running the CLI's own JS under `process.execPath` sidesteps the shims entirely and needs
  // no shell (which would bring quoting problems of its own), and it is what the shims do.
  const tsxCli = join("node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(tsxCli)) {
    console.error(`run-smoke: ${tsxCli} not found — run npm ci first.`);
    process.exit(2);
  }

  const results: Array<{ name: string; ok: boolean; ms: number; note: string; pending: boolean }> = [];
  for (const name of selected) {
    const started = Date.now();
    const timeout = TIMEOUT_MS[name] ?? DEFAULT_TIMEOUT_MS;
    process.stdout.write(`\n━━━ ${name} (${MANIFEST[name]}) ━━━\n`);
    // stdout stays INHERITED so a long or hanging script prints as it goes — piping it
    // meant nothing appeared until the child exited, which for a hang is not until the
    // timeout fires. Only stderr is piped, and only because the PENDING marker is written
    // there (see below); it is replayed the instant the child exits, so a failing script's
    // stack trace is still shown, just after its stdout rather than interleaved with it.
    const r = spawnSync(process.execPath, [tsxCli, join("scripts", `${name}.ts`)], {
      env,
      stdio: ["inherit", "inherit", "pipe"],
      timeout,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.stderr) process.stderr.write(r.stderr);
    const ms = Date.now() - started;
    const timedOut = r.error && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    // A bug-tier script under --bugs passes by still reproducing its documented bug
    // (exit 3), and FAILS by passing: the fix has landed and the script needs promoting.
    const expectBug = bugs && MANIFEST[name] === "bug";
    const ok = !timedOut && (expectBug ? r.status === EXIT_KNOWN_BUG : r.status === 0);

    // A script that degraded rather than fully verified something signals it with a
    // "PENDING: <reason>" line on STDERR — stderr, not stdout, precisely so that stdout can
    // stay inherited and live (see scripts/smoke-contact-profile-format.ts for
    // the first user of this). This is a general runner capability, not special-cased to
    // one script: any smoke script with an environment-dependent gap can use it, and a
    // green exit code alone can no longer read as "fully verified" for that row.
    const pendingReasons = [...(r.stderr ?? "").matchAll(/^PENDING:\s*(.+)$/gm)].map((m) => m[1].trim());
    const pending = ok && pendingReasons.length > 0;

    results.push({
      name,
      ok,
      ms,
      pending,
      note: timedOut
        ? `timed out after ${timeout / 1000}s`
        : expectBug
          ? r.status === EXIT_KNOWN_BUG
            ? "known bug still reproduces (expected)"
            : r.status === 0
              ? "FIXED — every known-bug check now passes; move it out of the bug tier"
              : `exit ${r.status ?? r.signal} — an ordinary check failed, not just the known bug`
          : r.status !== 0
          ? `exit ${r.status ?? r.signal}`
          : pending
            ? `PENDING: ${pendingReasons.join("; ")}`
            : "",
    });
  }

  const failed = results.filter((r) => !r.ok);
  const pending = results.filter((r) => r.pending);
  console.log("\n" + "═".repeat(72));
  for (const r of results) {
    const label = !r.ok ? "FAIL" : r.pending ? "PEND" : " ok ";
    console.log(`${label}  ${r.name.padEnd(40)} ${(r.ms / 1000).toFixed(1).padStart(6)}s  ${r.note}`);
  }
  console.log("═".repeat(72));
  console.log(`${results.length - failed.length}/${results.length} passed in ${(results.reduce((s, r) => s + r.ms, 0) / 1000).toFixed(0)}s`);
  if (pending.length > 0) {
    console.log(
      `${pending.length} script${pending.length === 1 ? "" : "s"} reported PENDING coverage — passing but incomplete; see notes above.`
    );
  }
  process.exit(failed.length > 0 ? 1 : 0);
}

main();
