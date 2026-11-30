# NEXUS security

## In place today (local single-owner build; covered by tests)
- Passwords hashed with scrypt; login rate limiting; sessions in an httpOnly SameSite=Strict cookie (only the SHA-256 hash is stored).
- Host allowlist (421), CSRF header and Origin check on state-changing requests, Content-Security-Policy.
- Action catalogue with roles; agents capped at read / write / research.
- External actions (email, WhatsApp, calls, proposals, publishing) require a human approval bound to the payload hash, single use. The orchestrator cannot approve.
- Audit log with secret redaction. Memory refuses anything that looks like a credential.
- Secrets live in `.env` only; the UI and database never hold API keys.

## Designed and tested locally, not yet applied (Phase 2 migrations)
- Deny-by-default grants, RLS on every table, roles read from a table users cannot write (never from JWT metadata), single owner, deactivation cuts access immediately, approvals decidable only by a signed-in owner session, content approval/assignment only by the owner, employee limited to assigned items and three fields, private storage bucket, append-only audit log.

## Not in place yet (required before any public deployment)
- Owner and Social Media Manager roles, invitations, deactivation (Phase 2).
- Row Level Security on every table, with policies that deny by default (Phase 2/3).
- Storage policies so the Social Media Manager can only fetch assigned, approved content.
- Agent/tool-level role enforcement: the Social Media Manager must be unable to invoke owner-only agents even by crafting requests.
- Hosted-origin hardening (CORS, HTTPS-only cookies, rate limits on invitation endpoints).

## Rules for the role system
- Enforce at the API, the database and storage, never only in the UI.
- Supabase service-role key exists only on the backend host, never in browser code or the repository.
- An employee cannot change her own role. The owner has final approval authority over content.
- No automatic publishing to Instagram.

## Test plan before going public
A test suite that signs in as each role and asserts denial for every owner-only route, table, storage object and agent tool; RLS tests run against a real Supabase/PostgreSQL instance; a secrets scan of the repository.
