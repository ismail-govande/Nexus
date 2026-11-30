/**
 * Supabase gateway (server only). Every call NEXUS makes to Supabase goes through here.
 *
 *  - Sign-in happens on the backend; tokens are handed to the browser only as httpOnly cookies.
 *  - Access tokens are verified locally against the project's published signing keys (getClaims).
 *  - Data for a signed-in person is read and written WITH THEIR OWN TOKEN, so the database's Row Level
 *    Security decides what they can see and change (not just this code).
 *  - The secret key is used only for admin operations (invite, deactivate, reactivate) and never leaves this file.
 *
 * Tests replace the gateway with setSupabaseGatewayForTests().
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type AppRole = 'owner' | 'social_media_manager';
export type Profile = { id: string; email: string; display_name: string | null; role: AppRole; status: 'invited' | 'active' | 'deactivated'; last_login_at: string | null };
export type Tokens = { accessToken: string; refreshToken: string; expiresAt: number; userId: string };

export interface SupabaseGateway {
  signIn(email: string, password: string): Promise<Tokens>;
  refresh(refreshToken: string): Promise<Tokens>;
  /** Returns the user id if the access token is valid and unexpired, else null. */
  verify(accessToken: string): Promise<string | null>;
  /** The caller's own profile, read with their token (RLS: you can read your own row). */
  ownProfile(accessToken: string, userId: string): Promise<Profile | null>;
  /** Sets a new password for the signed-in person (their session, not the secret key). */
  setPassword(tokens: Pick<Tokens, 'accessToken' | 'refreshToken'>, password: string): Promise<void>;
  /** Revokes the refresh tokens of this session. */
  signOut(accessToken: string): Promise<void>;
  /** A database client acting as this person; every query is subject to their RLS policies. */
  asUser(accessToken: string): SupabaseClient;
  /** Admin client (secret key). Only for the narrow owner-initiated operations in team.ts. */
  admin(): SupabaseClient;
}

const env = (k: string) => (process.env[k] ?? '').trim();
const AUTH_OPTS = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } as const;

function requireEnv() {
  const url = env('SUPABASE_URL');
  const pub = env('SUPABASE_PUBLISHABLE_KEY');
  if (!url || !pub) throw new Error('Supabase is not configured (SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env)');
  return { url, pub };
}

let anonSingleton: SupabaseClient | null = null;
const anon = () => {
  if (!anonSingleton) {
    const { url, pub } = requireEnv();
    anonSingleton = createClient(url, pub, { auth: AUTH_OPTS });
  }
  return anonSingleton;
};

const toTokens = (s: { access_token: string; refresh_token: string; expires_at?: number; user: { id: string } }): Tokens => ({
  accessToken: s.access_token,
  refreshToken: s.refresh_token,
  expiresAt: s.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
  userId: s.user.id,
});

const realGateway: SupabaseGateway = {
  async signIn(email, password) {
    const { data, error } = await anon().auth.signInWithPassword({ email, password });
    if (error || !data.session) throw new Error(error?.message ?? 'Sign-in failed');
    return toTokens(data.session);
  },
  async refresh(refreshToken) {
    const { data, error } = await anon().auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session) throw new Error(error?.message ?? 'Session expired');
    return toTokens(data.session);
  },
  async verify(accessToken) {
    const { data, error } = await anon().auth.getClaims(accessToken);
    if (error || !data?.claims?.sub) return null;
    return String(data.claims.sub);
  },
  async ownProfile(accessToken, userId) {
    const { data, error } = await this.asUser(accessToken).from('profiles').select('id, email, display_name, role, status, last_login_at').eq('id', userId).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as Profile | null) ?? null;
  },
  async setPassword(tokens, password) {
    const { url, pub } = requireEnv();
    const c = createClient(url, pub, { auth: AUTH_OPTS });
    const { error: e1 } = await c.auth.setSession({ access_token: tokens.accessToken, refresh_token: tokens.refreshToken });
    if (e1) throw new Error(e1.message);
    const { error } = await c.auth.updateUser({ password });
    if (error) throw new Error(error.message);
  },
  async signOut(accessToken) {
    if (!env('SUPABASE_SECRET_KEY')) return;
    await this.admin().auth.admin.signOut(accessToken, 'local');
  },
  asUser(accessToken) {
    const { url, pub } = requireEnv();
    return createClient(url, pub, { auth: AUTH_OPTS, global: { headers: { Authorization: `Bearer ${accessToken}` } } });
  },
  admin() {
    const url = env('SUPABASE_URL');
    const secret = env('SUPABASE_SECRET_KEY');
    if (!url || !secret) throw new Error('Supabase admin key is not configured (SUPABASE_SECRET_KEY in .env)');
    return createClient(url, secret, { auth: AUTH_OPTS });
  },
};

let override: SupabaseGateway | null = null;
export const supabase = (): SupabaseGateway => override ?? realGateway;
export function setSupabaseGatewayForTests(g: SupabaseGateway | null) {
  override = g;
}

/** Turns a Supabase/PostgREST error into a short message that is safe to show (no internals). */
export function dbErrorMessage(e: { message?: string; code?: string } | null | undefined): string {
  const m = e?.message ?? 'Database error';
  if (/row-level security/i.test(m)) return 'Not allowed for your role';
  if (/permission denied/i.test(m)) return 'Not allowed for your role';
  return m.length > 300 ? `${m.slice(0, 300)}…` : m;
}
