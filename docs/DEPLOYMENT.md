# NEXUS deployment plan

**Status: nothing is deployed.** This is the plan for Phase 3. NEXUS must not be made public until the security tests in SECURITY.md pass.

## Components and who does what
| Component | Service | Needs from the owner |
|---|---|---|
| Source control | Private GitHub repo, `main` (production) and `development` branches | Create the repo; approve the first commit (nothing is committed yet) |
| Frontend | Netlify (React build) | Connect the GitHub repo; set env vars |
| Auth, database | Supabase Auth + PostgreSQL with Row Level Security | Create a Supabase project; share the **public** URL and anon key; keep the service-role key only in the backend host |
| Backend and scheduler | A persistent Node.js host (not serverless) | Choose a provider (e.g. Fly.io, Railway, Render or a VPS); research tasks run for many minutes |
| File storage | Supabase Storage (private buckets, signed URLs) | None beyond the project |
| AI | Claude API key | Add to the backend host's secrets only |

Frontend deploys do **not** deploy the backend or apply database migrations. Each has its own step.

## Netlify settings (planned)
- Build command `npm run web:build`, publish directory `dist-web`, SPA fallback `/* /index.html 200`.
- Env vars: `VITE_API_URL` (backend URL), `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Never the service-role key.
- Supabase Auth: add the Netlify URL and deploy-preview URLs to the redirect allow-list.
- Enable Deploy Previews and test them before production.

## Backend host (planned)
Run `npm run backend` behind HTTPS. Today the Host allowlist only accepts the local address; a configurable public-origin setting (not yet implemented) must be added so the allowlist and CORS accept only the real origins. The scheduler runs inside this process.

## Secrets
Only in `.env` locally and in the host's secret store in production. `.env.example` lists names without values. Never commit `.env`.

## Migrating existing data
One-way, scripted export from SQLite to PostgreSQL with row counts compared before and after. The local database is never modified or deleted by the migration.

## Order of work
1. Owner creates Supabase project and GitHub repo. 2. Migrations + RLS + tests. 3. Backend host. 4. Netlify preview. 5. Security tests pass. 6. Production.
