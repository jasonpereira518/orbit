# Error experience, step 2: decisions made while building

The plan is `2026-12-31-error-experience-step-2.md`. This file lists what was decided on the way, and why.

## Before the build
- **Pull request 847** also closes three leaks found while it was brought up to date: the driver's own error from a grouped write, an uncaught failed query read as stack frames, and the same through Sentry's handler for unhandled rejections.
- **Errors are saved only where page views are:** not on previews, and not on `next dev` with a real database. Otherwise a developer's own crashes would land on the Errors page.

## The table
- **Its own `save_key` column** on notes and reminders. `external_id` already means "not written by hand" to the activity page and the admin trends.
- **The data export has six columns:** day, page, words, count, first and last time. Everything else is Orbit's own.

## Messages that no longer hold a person's content
