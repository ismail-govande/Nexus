# NEXUS development status

Last verified: 2026-11-22 (Asia/Kolkata). Phase numbering follows the master roadmap (11 phases). Statuses mean:
**Available** = built and tested · **In development** = partly built · **Requires setup** = waiting on an account or credentials from the owner · **Coming** = planned, not built · **Blocked** = cannot proceed.

## Verified baseline (measured, not reported)
| Check | Result |
|---|---|
| `npm test` | 207 tests pass (application, Supabase-mode auth and route sweep, 119 database security tests) |
| `npm run typecheck` | clean |
| `npm run web:build` | builds |
| Git | repository initialised, **no commits yet**; everything is untracked and uncommitted |

The previous session reported 69 tests; the measured count at the start of this session was 73. Its research figures (26 businesses researched, 3 qualified) were a point-in-time report, not a current fact. Live numbers come from the database (see "Lead engine" below).

## Phase 1 — Foundation: Available
- Backend (Express 5, 127.0.0.1:4600), SQLite with migrations, local owner account, sessions, CSRF/Host/Origin checks, CSP, audit log with redaction. **Tested** (`tests/auth`, `permissions`, `api`).
- Chat and orchestrator with offline command mode when Claude is not connected. **Tested** (`tests/orchestrator`).
- Agent task runner, memory, scheduler with execution records and missed-run recovery. **Tested** (`tests/scheduler`, `orphans`, `runloop`).
- **Assistant redesign (this session):** the oversized static orb is gone. `NexusCore` is a compact (54–60 px) state-aware indicator with seven states (idle, listening, thinking, agent working, speaking, error, offline). Listening and speaking only animate from real audio levels and are never entered today because voice is Phase 5. The fake animated waveform was removed. Verified in a browser at desktop and phone widths, no console errors. No automated UI tests exist yet.
- **Agent activity panel:** reads the task's real log: agent, task, progress, stage, searches and pages counted from the log, saved leads, completed and current steps, remaining batches, errors, last result. Nothing is decorative.
- **Branding:** page title, meta tags, package metadata, README, sidebar, login and splash use NEXUS and the tagline; `app.setName('NEXUS')` in the desktop shell.
  - Not done: a packaged macOS app (bundle display name, icon set) needs an installer build (e.g. electron-builder), which is not configured. In development the macOS menu/Dock may still show "Electron". The web app is unaffected.
- **Roadmap page** and per-module status labels use one data file (`apps/web/src/roadmap.ts`). Locked modules are labelled with their phase and are not clickable features.

## Phase 2 — Role system: In development
**Database layer applied to Supabase (project `creator-loom-nexus`) on 2026-11-23, with the owner's approval, and verified.**
- Seven migrations in `supabase/migrations/` (file names match the live migration history). 36 tables, 50 policies, private `reels` bucket, 20 agents seeded (5 built).
- Live verification (read-only): RLS on every table; `anon` has no privilege on any table; every policy targets `authenticated`; the 12 non-owner policies are exactly the intended set; no functions in `public`; every SECURITY DEFINER helper pins `search_path`; all foreign keys indexed; bucket private; auth triggers enabled. Supabase security advisor: 0 findings. Performance advisor: unused-index notices (empty database) and 10 "multiple permissive policies" notes (owner + employee policies on the same table, deliberate).
- 119 database security tests (`tests/db/rls.test.ts`) run the same SQL on a local PGlite copy; a mutation check confirmed they catch removed protections.
- No data yet: 0 profiles. The owner account must be bootstrapped once (`supabase/bootstrap/owner.example.sql`).
- **App side (built 2026-11-23, tested with a fake Supabase gateway, NOT yet verified against the live project):**
  - Supabase sign-in through the backend; tokens only in httpOnly SameSite=Strict cookies; role read from `profiles` on every request (15 s cache, cleared on deactivation); local login kept for tests and as a fallback mode.
  - Role model: the Social Media Manager has an explicit allow-list (`social.workspace`, `profile.self`). A test sweeps every registered API route as her and requires 403 on all owner routes (it caught and fixed one route that validated input before checking the role).
  - Team & Access page (invite, resend, revoke, deactivate with ban and assignment cancellation, reactivate, last sign-in, activity). Accept-invitation page with password setup.
  - Social content: owner pipeline page (create, quality check, approve, reject, assign, upload to the private bucket) and the employee workspace (assigned items, calendar, preview and download via short-lived signed links, copy caption and hashtags, mark ready / published with the Instagram link, assignment notes, published history). All reads and writes use the person's own Supabase session, so the database rules apply.
  - Known limit: invitation links point at `NEXUS_PUBLIC_URL` (this computer) until Phase 3 deploys NEXUS online.
  - Live verification (2026-11-23): `SUPABASE_URL` typo fixed; Supabase integration test passes (20 agents, 1 account). The owner signed in through Supabase; `/api/me`, Dashboard, Team & Access and Content load live; session tokens are not readable by page scripts. Invitation sent, accepted and password set live; the employee profile was created by the database trigger with the invited role. Signed in as the employee in the app, a live sweep of 36 owner routes (21 reads, 15 writes) returned 403 for every one, the navigation showed only her two workspace pages, and session tokens were not readable by page scripts. **Not yet tried live:** a Reel moving through approve → assign → preview/download → published.
- Not built: owner approvals through the Supabase session (the local approvals table is still used), and the SQLite to PostgreSQL data copy.

## Phase 3 — Production infrastructure: Requires setup / Coming
Not started. `.env.example` and `.gitignore` exist. No Supabase, GitHub, Netlify or hosted backend exists. See DEPLOYMENT.md for the plan and what only the owner can do.

## Phase 4 — Business intelligence: In development
- **Lead engine (Available, tested):** research → validate → de-duplicate → independent verification (DNS and page probes) → score → save → report (md/json/csv); coverage history; 9:00 AM Asia/Kolkata automation. Hard rules (never invent, directories are not websites, uncertain does not count, never pad) are enforced in code and tests.
- **Live yield (In development):** the 20 per day target is **not** being met. Results so far come from the live runs in `data/reports/`; qualification rates differ sharply by industry (small hospitality businesses qualify; real estate, dental and wellness mostly have websites). Run state and counts must be read from the database, not from this document.
- Not built: redesign opportunity list, website audits, strategy and proposals, full CRM board (stages and follow-ups exist in the Lead Database).

## Phases 5–10: Coming
Voice, sales automation (email, WhatsApp, calling), NEXUS Vision, personal assistant, social media, analytics. Nothing is built; integrations in Settings show "phase N / missing credentials" honestly.

## Phase 11 — NEXUS Finance: documented only
See FUTURE_ROADMAP.md. Not started by design.

## Known issues and risks
- Research depends on the owner's Claude account usage. A usage limit now stops a run cleanly (tested), but research cannot continue until it resets.
- A batch that exceeds 25 minutes returns nothing (results are only saved when a batch finishes).
- `normalized_name` for businesses saved before the alias fix may contain alias text; duplicate detection also uses phone and social URLs.
- The research subprocess can be orphaned if the whole machine sleeps or is killed; the pid-aware reaper marks such runs failed when the next run starts.
- No automated UI/browser tests.
