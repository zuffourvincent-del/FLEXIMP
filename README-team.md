# FLEXIMP team edition

The original tracker at the repository root is separate and unchanged. The team edition lives under `team/`; do not use real orders for a staging test.

## Team features

- **Needs attention** groups non-delivered orders with overdue milestones (departure while in production, arrival, or in-house date), unpaid orders, and non-delivered orders missing a follow-up owner or next action. Dates use the Madagascar calendar day. Editors and Admins can set follow-up fields in **Edit**. Backup and spreadsheet export/import include both fields.
- **History** shows the latest 100 changes per order, with Madagascar timestamps, actor email, and before/after values. History starts when the migration is applied; earlier changes are not inferred. No history is written for a rejected save.
- **Team access** lets Admins invite Editors and Viewers at the two approved work domains and track pending and accepted invitations. Public sign-up remains disabled. [Configure invitation delivery](README-invitations.md) before enabling sends.

## Updating an existing team deployment

1. Apply the three files in `supabase/migrations/` in filename order, after the original schema (an untouched copy is in `tests/fixtures/base.sql`). These updates do not copy, replace, or backfill orders.
2. Deploy the invitation Edge Function as described in the [invitation guide](README-invitations.md). Keep email delivery disabled until an approved sending service has been tested. SQL and Edge updates can be rolled out before the browser UI.
3. Set `teamAdditions: true` in `team/config.js` only after the database and Edge Function are verified, then publish through GitHub Pages. Verify the login page, the role on a real sign-in, and attempts to read without a role. Test edits and conflicts using a disposable workspace.

## Regression tests

Install Playwright and PGlite in a disposable checkout. Serve the repository with `python -m http.server 8767`, then run `node tests/staging-browser.cjs` against that local URL (uses a browser mock with synthetic data, not the live project). Run `node tests/follow-up.mjs`, `node tests/order-audit.mjs` and `node tests/invitations-database.mjs` with PGlite. The invitation HTTP unit tests use Node with native TypeScript stripping: `node --experimental-strip-types tests/invitations-handler.mjs`.
