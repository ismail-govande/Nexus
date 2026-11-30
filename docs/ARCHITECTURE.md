# NEXUS architecture

NEXUS is a web application with a **persistent backend**. Electron is an optional desktop window; it is not the product.

```
apps/web        React 19 + Vite UI (served by the backend from dist-web)
apps/backend    Express 5 API, auth, SSE chat, scheduler host, CLI (leads:run|import|report|status)
apps/desktop    Optional Electron window; starts/attaches to the backend
packages/
  config               environment and paths
  database             SQLite (WAL) + migrations
  shared-types         shared types
  permissions          action catalogue, roles, single-use approvals, audit log
  integrations         Claude API / Claude Code adapters, Google Places, integration registry
  agent-orchestrator   agents, tasks, memory, tools, chat
  lead-generation      hunter, verifier, scoring, store, coverage, reports
  automation           croner scheduler, execution records
```

## Why the backend is separate and persistent
Research tasks run for many minutes and the 9:00 AM schedule must run with the browser closed. These cannot run in browser code or short-lived serverless functions. The backend owns the database, the scheduler and every integration secret.

## Request path
Browser → backend (`127.0.0.1:4600`): Host allowlist, CSRF header, Origin check, httpOnly session cookie, role check (`can(req, action)`), handler. The UI never holds API keys.

## Agents and tools
Agents are capped at read / write / research. Anything that reaches a person (email, WhatsApp, call, proposal, post) is an `external` action that requires a human approval bound to the payload hash, single use. The orchestrator cannot approve.

## Lead pipeline
`researchBatch` (Claude with WebSearch/WebFetch, structured output, 25 min limit, search budget in the prompt) → `ingestCandidate` (zod validation; advisory opportunity copy never discards a business) → duplicate check → independent verifier (own-domain probes incl. bare-name variants, parked-page detection, name/location match) → scoring (configurable 100 points) → save → coverage → report. A usage or rate limit stops the run; only completed batches are counted.

## Process ownership
A task started from the CLI records its pid (`created_by = cli:<pid>`). The backend's reaper only fails tasks whose owner process is gone, so restarting the backend does not kill a live CLI run. Verified live.

## Planned production architecture (not built)
React on Netlify · Supabase Auth + PostgreSQL (RLS) · persistent Node backend and scheduler on a long-running host · object storage for Reels · Claude API. See DEPLOYMENT.md. SQLite is the local store today; a safe one-way migration to PostgreSQL is a Phase 3 task and must not delete local data.
