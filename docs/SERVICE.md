# Keeping the backend running (scheduled runs)

The 9:00 AM Asia/Kolkata lead run only fires while the backend process is running. If it is not, the missed run is recorded on the next start and can be retried from the Dashboard — it is never silently skipped or faked.

Start manually: `npm run backend` (the desktop app also starts it when needed; logs in `data/logs/backend.log`).

## Optional: start at login with launchd (NOT installed automatically)
Create `~/Library/LaunchAgents/com.creatorloom.nexus.plist` with `ProgramArguments` = `[<path to node>, <project>/node_modules/.bin/tsx, <project>/apps/backend/src/server.ts]`, `WorkingDirectory` = the project folder, `RunAtLoad` and `KeepAlive` true, then `launchctl load ~/Library/LaunchAgents/com.creatorloom.nexus.plist`. Remove with `launchctl unload`. This changes login items, so do it only if you want it.
