import { getConfig, nowIso } from '../config/index.js';
import { getDb, json } from '../database/index.js';
import type { IntegrationInfo, IntegrationState } from '../shared-types/index.js';
import { providerById } from './llm/index.js';
import { placesConfigured, searchPlaces } from './googlePlaces.js';
import { schedulerActive } from '../automation/scheduler.js';
import { supabase } from './supabase.js';

type Def = {
  key: string;
  name: string;
  purpose: string;
  phase: number;
  built: boolean;
  configured: () => boolean;
  setup: string[];
  test?: () => Promise<{ ok: boolean; detail: string }>;
};

const DEFS = (): Def[] => {
  const cfg = getConfig();
  return [
    {
      key: 'claude-code',
      name: 'Claude (via Claude Code CLI)',
      purpose: 'NEXUS brain: chat, orchestration and web research using the Claude Code sign-in on this Mac',
      phase: 1,
      built: true,
      configured: () => true,
      setup: ['In Terminal run: claude auth login', 'Then press Test here. NEXUS runs Claude Code headless in an empty folder with no project settings.'],
      test: () => providerById('claude-code').check(),
    },
    {
      key: 'anthropic-api',
      name: 'Claude (Anthropic API)',
      purpose: `NEXUS brain via the official SDK · model ${cfg.llm.model}`,
      phase: 1,
      built: true,
      configured: () => cfg.llm.anthropicKeySet,
      setup: ['Create a key at console.anthropic.com → API Keys', 'Add ANTHROPIC_API_KEY=… to .env', 'Restart the backend and press Test'],
      test: () => providerById('anthropic-api').check(),
    },
    {
      key: 'google-places',
      name: 'Google Places API',
      purpose: 'Optional official business discovery (name, address, phone, website on record, Maps link)',
      phase: 2,
      built: true,
      configured: placesConfigured,
      setup: ['Google Cloud Console → enable "Places API (New)"', 'Create an API key restricted to Places API', 'Add GOOGLE_PLACES_API_KEY=… to .env and restart'],
      test: async () => {
        const r = await searchPlaces('architecture firm in Austin, Texas', 1);
        return { ok: true, detail: `Places API reachable (${r.length} result)` };
      },
    },
    {
      key: 'supabase',
      name: 'Supabase (accounts, roles, content database)',
      purpose: 'Owner and Social Media Manager sign-in, invitations, the social content workflow and private Reel storage',
      phase: 2,
      built: true,
      configured: () => cfg.supabase.configured,
      setup: ['Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to .env (backend only)', 'Add SUPABASE_SECRET_KEY to .env for invitations and deactivation (never in the browser)', 'Restart the backend and press Test'],
      test: async () => {
        if (!cfg.supabase.adminConfigured) {
          const res = await fetch(`${cfg.supabase.url}/auth/v1/health`, { headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY ?? '' } });
          return { ok: res.ok, detail: res.ok ? 'Auth service reachable (add SUPABASE_SECRET_KEY to test the database)' : `Auth service answered HTTP ${res.status}` };
        }
        const admin = supabase().admin();
        const [agents, people] = await Promise.all([admin.from('agents').select('id', { count: 'exact', head: true }), admin.from('profiles').select('id', { count: 'exact', head: true })]);
        if (agents.error) return { ok: false, detail: `Database: ${agents.error.message}` };
        if (people.error) return { ok: false, detail: `Database: ${people.error.message}` };
        return { ok: true, detail: `Database reachable: ${agents.count} agents registered, ${people.count} account(s)` };
      },
    },
    { key: 'elevenlabs', name: 'ElevenLabs', purpose: 'NEXUS voice and internal voiceovers', phase: 5, built: false, configured: () => cfg.keys.elevenlabs, setup: ['Phase 5'] },
    { key: 'deepgram', name: 'Deepgram', purpose: 'Speech recognition', phase: 5, built: false, configured: () => cfg.keys.deepgram, setup: ['Phase 5'] },
    { key: 'retell', name: 'Retell AI / Vapi', purpose: 'Approved AI business calls', phase: 6, built: false, configured: () => cfg.keys.retell || cfg.keys.vapi, setup: ['Phase 4'] },
    { key: 'twilio', name: 'Telephony (Twilio)', purpose: 'Phone numbers for approved calls', phase: 6, built: false, configured: () => cfg.keys.twilio, setup: ['Phase 4'] },
    { key: 'whatsapp', name: 'WhatsApp Business Platform', purpose: 'Official WhatsApp messaging (approved templates only)', phase: 6, built: false, configured: () => cfg.keys.whatsapp, setup: ['Phase 4'] },
    { key: 'gmail', name: 'Gmail', purpose: 'Approved cold email and replies', phase: 6, built: false, configured: () => cfg.keys.gmail, setup: ['Phase 4'] },
    { key: 'instagram', name: 'Instagram (Meta API)', purpose: 'Own-account content insights; never auto-publishes', phase: 9, built: false, configured: () => cfg.keys.instagram, setup: ['Phase 7'] },
    { key: 'mediapipe', name: 'MediaPipe (local)', purpose: 'Hand-gesture control, on-device', phase: 7, built: false, configured: () => false, setup: ['Phase 5'] },
    { key: 'face-verification', name: 'Face verification (local)', purpose: 'Optional enrolment-based check, on-device only', phase: 7, built: false, configured: () => false, setup: ['Phase 5'] },
    { key: 'scheduler', name: 'NEXUS scheduler (built-in)', purpose: 'Persistent automations while the backend runs (n8n optional)', phase: 2, built: true, configured: () => true, setup: ['Runs inside the backend service. Keep `npm run backend` running (or install the launchd service) for 9:00 AM runs.'] },
  ];
};

type StatusRow = { key: string; status: IntegrationState; last_success_at: string | null; last_error: string | null; details_json: string | null };

export function setIntegrationStatus(key: string, status: IntegrationState, detail: string): void {
  const now = nowIso();
  getDb()
    .prepare(
      `INSERT INTO integration_status (key, status, last_success_at, last_error, details_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET status = excluded.status,
         last_success_at = COALESCE(excluded.last_success_at, integration_status.last_success_at),
         last_error = excluded.last_error, details_json = excluded.details_json, updated_at = excluded.updated_at`,
    )
    .run(key, status, status === 'connected' ? now : null, status === 'connected' ? null : detail, JSON.stringify({ detail }), now);
}

export function listIntegrations(): IntegrationInfo[] {
  const rows = new Map((getDb().prepare('SELECT * FROM integration_status').all() as StatusRow[]).map((r) => [r.key, r]));
  return DEFS().map((d) => {
    const row = rows.get(d.key);
    let state: IntegrationState;
    let detail: string;
    if (!d.built) {
      state = d.configured() ? 'disconnected' : 'not_built';
      detail = `Adapter arrives in Phase ${d.phase}${d.configured() ? ' (credentials already present)' : ''}`;
    } else if (d.key === 'scheduler') {
      state = schedulerActive() ? 'connected' : 'disconnected';
      detail = schedulerActive() ? 'Running in this backend process' : 'Not running in this process (start the backend: npm run backend)';
    } else if (!d.configured()) {
      state = 'missing_credentials';
      detail = 'Credentials not set';
    } else if (row) {
      state = row.status;
      detail = json<{ detail?: string }>(row.details_json, {}).detail ?? '';
    } else {
      state = 'disconnected';
      detail = 'Not tested yet — press Test';
    }
    return { key: d.key, name: d.name, purpose: d.purpose, phase: d.phase, state, detail, lastSuccessAt: row?.last_success_at ?? null, lastError: row?.last_error ?? null, setup: d.setup, canTest: d.built && !!d.test && d.configured() };
  });
}

export async function testIntegration(key: string): Promise<IntegrationInfo> {
  const def = DEFS().find((d) => d.key === key);
  if (!def || !def.test) throw new Error('This integration has no test yet');
  try {
    const r = await def.test();
    setIntegrationStatus(key, r.ok ? 'connected' : 'error', r.detail);
  } catch (err) {
    setIntegrationStatus(key, 'error', (err as Error).message);
  }
  return listIntegrations().find((i) => i.key === key)!;
}
