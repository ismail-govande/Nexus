# Changelog

## 2026-11-22 — Assistant redesign, branding, roadmap, pipeline hardening
### Interface
- Replaced the oversized orb with `NexusCore`, a compact seven-state indicator; removed the fake waveform.
- New assistant layout: status header, prominent chat and command input, quick commands, and a side rail with real agent activity, pending approvals and today's numbers. Responsive down to phone width (collapsible navigation).
- Dashboard hero reduced and state-aware.
- Roadmap page with real per-feature statuses; locked modules show their phase. Integration phase numbers renumbered to the 11-phase roadmap.
### Branding
- NEXUS title, meta tags, package metadata, README, desktop app name, tagline.
### Lead pipeline (found by spot-checking live results)
- Verifier: possessive/accented names now match page text; bare-name domains are probed; alias text ignored; GoDaddy parking pages recognised.
- Schema: advisory opportunity copy no longer discards a researched business; rejected names can be retried; rejections report what was received.
- Provider: timeout/cancel reported as such; search/page counters fixed; explicit search budget in the prompt; limit 25 min.
- Run loop: stops at a usage/rate limit; counts only completed batches; "failed" when nothing completed; verifier network passed through.
- Orphan handling: dead task/run rows are closed with a reason; live CLI runs are preserved (pid-aware).
### Tests
- 51 → 73 tests (verifier regressions, orphan reaping, provider process handling with a fake binary, run loop, advisory schema).

## 2026-11-23 — Phase 2: database migrations (written, not applied)
- Added `supabase/migrations/` (7 files), `supabase/bootstrap/owner.example.sql`, `tests/db/` (PGlite harness, Supabase stub, 119 security tests). `@electric-sql/pglite` added as a pinned dev dependency.
- Supabase MCP server added to `.mcp.json` (project id only, no secrets) and Supabase agent skills installed under `.agents/skills`.
- Read-only inspection confirmed the project `creator-loom-nexus` is empty and healthy.
- Applied all seven migrations to Supabase with the owner's approval (2026-11-23). Verified live; security advisor clean. Local migration files renamed to the live version numbers.
- Fixed: the lead CLI gave up on a run after 60 minutes and closed the database under it (crashing the run after 16 leads were saved). It now waits for the run to finish.

## 2026-11-23 — Phase 2 app side (built; live verification pending)
- Supabase sign-in via the backend (httpOnly cookies), role from `profiles`, explicit allow-list for the Social Media Manager, route-sweep test.
- Team & Access, accept-invitation page, owner content pipeline page, employee workspace and published history.
- Supabase integration test in Settings. `@supabase/supabase-js` 2.119.2 pinned.
- Fixed: `/api/approvals/:id/decision` validated input before checking the role.
