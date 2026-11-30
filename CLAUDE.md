# NEXUS — The Creator Loom's Personal AI Operating System

Electron desktop app + persistent local backend. **Website development is the only client-facing service**; video editing is an internal marketing tool only. Never use any other name for the assistant.

## Architecture
```
apps/desktop   Electron shell (window only; spawns/attaches to the backend)
apps/backend   Express 5 API on 127.0.0.1:4600, auth, SSE chat, serves dist-web
apps/web       React 19 + Vite UI (dark glass, crimson #B51F2A)
packages/      config · database (SQLite/WAL, migrations) · permissions (+approvals, audit)
               integrations (Claude API / Claude Code adapters, Google Places, registry)
               agent-orchestrator (agents, tasks, memory, tools, chat) · lead-generation · automation (croner)
```
The backend is a separate process so scheduled 9:00 AM runs survive closing the window and native modules match system Node.

## Hard rules (do not weaken)
1. Never invent leads, emails, phones, addresses, websites, sources or results. Missing = "Not publicly found". Wording: "No official website found during research".
2. Maps / Instagram / Facebook / directory listings are **not** official websites. Uncertain businesses are not qualified; never pad to 20.
3. Agents and the scheduler are capped at read/write/research. External actions (calls, email, WhatsApp, publishing, proposals) need a human approval bound to the payload hash, single use. The orchestrator cannot approve.
4. No secrets in the UI, database or memory. `.env` only; never read or print it.
5. Never claim an integration works unless its test succeeded; never claim a schedule ran without an execution record.
6. Every visible button must work. Mock data only if clearly labelled and never in the live workflow.

## Commands
`npm run backend` · `npm run desktop` · `npm run web:build` · `npm run leads:run|import|report|status` · `npm test` · `npm run typecheck`

## Working style
Small verified steps; run `npm test && npm run typecheck` after code changes. Current status: `docs/DEVELOPMENT_STATUS.md` (11-phase roadmap; the old `docs/DEVLOG.md` is superseded).
