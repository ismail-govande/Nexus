/**
 * NEXUS backend service — persistent local API, agent task runner and scheduler.
 *   npm run backend   →  http://127.0.0.1:4600
 * Keep it running (or install the launchd service, docs/SERVICE.md) for scheduled 9:00 AM runs.
 */
import { pathToFileURL } from 'node:url';
import { getConfig } from '../../../packages/config/index.js';
import { recordMissedRuns, startScheduler, listAutomations } from '../../../packages/automation/scheduler.js';
import { createApp } from './app.js';
import { bootstrap, reapOrphanedTasks } from './bootstrap.js';

export function startServer() {
  const cfg = getConfig();
  bootstrap();
  const app = createApp();
  const fail = (err: NodeJS.ErrnoException) => {
    console.error(err.code === 'EADDRINUSE' ? `\n  Port ${cfg.port} is in use — NEXUS backend is probably already running at http://${cfg.host}:${cfg.port}\n` : `\n  NEXUS backend failed to start: ${err.message}\n`);
    process.exit(1);
  };
  const server = app.listen(cfg.port, cfg.host, (err?: Error) => {
    if (err) return fail(err);
    // Only the process that owns the port touches shared state (orphaned tasks, missed runs, schedule)
    const reaped = reapOrphanedTasks();
    const missed = recordMissedRuns();
    startScheduler();
    console.log(`\n  NEXUS backend · http://${cfg.host}:${cfg.port} (local only)`);
    if (reaped) console.log(`  ${reaped} task(s) from a previous run marked failed`);
    for (const m of missed) console.log(`  Missed scheduled run recorded: ${m.automation_id} at ${m.scheduled_for} (retry from the app)`);
    for (const a of listAutomations()) console.log(`  Automation "${a.name}": ${a.enabled ? `next run ${a.nextRun}` : 'disabled'}`);
    console.log('');
  });
  server.on('error', fail);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startServer();
