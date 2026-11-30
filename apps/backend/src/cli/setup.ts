/** npm run setup — creates folders + database, seeds automations, prints status. No accounts are created here. */
import { ensureDir, getConfig } from '../../../../packages/config/index.js';
import { closeDb, getDb } from '../../../../packages/database/index.js';
import { listAutomations } from '../../../../packages/automation/scheduler.js';
import { listIntegrations } from '../../../../packages/integrations/registry.js';
import { bootstrap } from '../bootstrap.js';
import { userCount } from '../auth.js';

const cfg = getConfig();
for (const p of [cfg.paths.data, cfg.paths.backups, cfg.paths.exports, cfg.paths.reports]) ensureDir(p);
bootstrap();
const tables = (getDb().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
console.log(`✓ Database: ${cfg.paths.db}`);
console.log(`  ${tables.length} tables: ${tables.join(', ')}`);
console.log(`✓ Owner account: ${userCount() ? 'exists' : 'not created yet — open the app to set it up'}`);
for (const a of listAutomations()) console.log(`✓ Automation "${a.name}" ${a.enabled ? `(next run ${a.nextRun})` : '(disabled)'}`);
for (const i of listIntegrations().filter((x) => x.phase <= 2)) console.log(`  ${i.name}: ${i.state} — ${i.detail}`);
closeDb();
