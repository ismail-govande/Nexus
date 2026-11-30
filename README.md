# NEXUS

**NEXUS — The Creator Loom AI Operating System.** *Your Intelligence. Your Agents. Your Command Centre.*

A web application with a persistent backend (agents, scheduler, database). The desktop window (Electron) is an optional shell; the product name everywhere is NEXUS. See `CLAUDE.md` for architecture and rules and `docs/DEVLOG.md` for status.

```bash
npm install
npm run backend        # http://127.0.0.1:4600 (open in a browser, or…)
npm run desktop        # optional desktop window (starts the backend if needed)
npm test && npm run typecheck
```
First launch asks you to create the owner account (stored locally, scrypt-hashed). To enable research, either `claude auth login` or put `ANTHROPIC_API_KEY` in `.env` (copy `.env.example`), then press **Test connection** in Settings → Integrations.
