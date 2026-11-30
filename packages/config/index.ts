import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

/** Project root (folder with package.json). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

const str = (k: string, d = '') => {
  const v = process.env[k];
  return v === undefined || v.trim() === '' ? d : v.trim();
};
const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return process.env[k] && Number.isFinite(v) ? v : d;
};

/** Read on every call so tests and long-running processes see the current environment. */
export function getConfig() {
  const dataDir = path.resolve(ROOT, str('NEXUS_DATA_DIR', 'data'));
  return {
    root: ROOT,
    port: num('NEXUS_PORT', 4600),
    /** Bind address. Local default 127.0.0.1; a hosted backend sets NEXUS_HOST=0.0.0.0 behind its HTTPS proxy. */
    host: str('NEXUS_HOST', '127.0.0.1'),
    timezone: str('NEXUS_TIMEZONE', 'Asia/Kolkata'),
    paths: {
      data: dataDir,
      db: path.join(dataDir, 'database', 'nexus.db'),
      backups: path.join(dataDir, 'backups'),
      exports: path.join(dataDir, 'exports'),
      reports: path.join(dataDir, 'reports'),
      webDist: path.join(ROOT, 'dist-web'),
      brand: path.join(ROOT, 'brand'),
    },
    llm: {
      provider: str('NEXUS_LLM_PROVIDER', 'auto') as 'auto' | 'anthropic-api' | 'claude-code',
      model: str('NEXUS_MODEL', 'claude-opus-5-5'),
      chatEffort: str('NEXUS_CHAT_EFFORT', 'medium') as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
      anthropicKeySet: !!str('ANTHROPIC_API_KEY'),
      claudeBin: str('NEXUS_CLAUDE_BIN', 'claude'),
    },
    leads: {
      dailyTarget: num('NEXUS_LEADS_DAILY_TARGET', 20),
      primaryCountry: str('NEXUS_LEADS_PRIMARY_COUNTRY', 'United States'),
      maxBatches: num('NEXUS_LEADS_MAX_BATCHES', 8),
      googlePlacesKeySet: !!str('GOOGLE_PLACES_API_KEY'),
    },
    /**
     * Supabase (Phase 2). Values are read by the backend only; the browser never receives a key or a token.
     * authProvider: 'supabase' when configured, 'local' otherwise (or forced with NEXUS_AUTH_PROVIDER).
     */
    supabase: {
      url: str('SUPABASE_URL').replace(/\/+$/, ''),
      configured: !!str('SUPABASE_URL') && !!str('SUPABASE_PUBLISHABLE_KEY'),
      adminConfigured: !!str('SUPABASE_URL') && !!str('SUPABASE_SECRET_KEY'),
    },
    authProvider: (str('NEXUS_AUTH_PROVIDER') || (str('SUPABASE_URL') && str('SUPABASE_PUBLISHABLE_KEY') ? 'supabase' : 'local')) as 'supabase' | 'local',
    /** The address people use to reach NEXUS. Invitation links send the employee here. */
    publicUrl: str('NEXUS_PUBLIC_URL', `http://127.0.0.1:${num('NEXUS_PORT', 4600)}`).replace(/\/+$/, ''),
    /** Presence only — values never leave the backend. */
    keys: {
      elevenlabs: !!str('ELEVENLABS_API_KEY'),
      deepgram: !!str('DEEPGRAM_API_KEY'),
      retell: !!str('RETELL_API_KEY'),
      vapi: !!str('VAPI_API_KEY'),
      twilio: !!str('TWILIO_ACCOUNT_SID') && !!str('TWILIO_AUTH_TOKEN'),
      whatsapp: !!str('WHATSAPP_ACCESS_TOKEN') && !!str('WHATSAPP_PHONE_NUMBER_ID'),
      gmail: !!str('GMAIL_CLIENT_ID') && !!str('GMAIL_CLIENT_SECRET'),
      instagram: !!str('IG_ACCESS_TOKEN') && !!str('IG_USER_ID'),
      n8n: !!str('N8N_WEBHOOK_URL'),
    },
  };
}
export type NexusConfig = ReturnType<typeof getConfig>;

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** YYYY-MM-DD in the configured timezone. */
export function dateInTz(d = new Date(), tz = getConfig().timezone): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export const nowIso = () => new Date().toISOString();
