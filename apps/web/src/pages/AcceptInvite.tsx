import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { NexusCore } from '../components/NexusCore';

/**
 * Landing page for the invitation email. Supabase puts the new session in the URL fragment (invitations cannot use
 * PKCE). We read it ONCE, remove it from the address bar straight away, and give it to the backend, which keeps it in
 * httpOnly cookies. Then she chooses her own password.
 */
let consumed: { accessToken: string; refreshToken: string; expiresAt?: number } | { error: string } | null = null;
function readLinkOnce() {
  if (consumed) return consumed;
  const p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  window.history.replaceState(null, '', '/accept-invite'); // never leave tokens in the address bar or history
  const err = p.get('error_description') || p.get('error');
  if (err) consumed = { error: err.replace(/\+/g, ' ') };
  else if (p.get('access_token') && p.get('refresh_token')) consumed = { accessToken: p.get('access_token')!, refreshToken: p.get('refresh_token')!, expiresAt: Number(p.get('expires_at')) || undefined };
  else consumed = { error: 'This page needs the link from your invitation email.' };
  return consumed;
}

export function AcceptInvite({ onDone }: { onDone: () => void }) {
  const [stage, setStage] = useState<'checking' | 'password' | 'error' | 'done'>('checking');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const link = readLinkOnce();
    if ('error' in link) {
      setError(link.error);
      setStage('error');
      return;
    }
    api
      .post<{ email: string }>('/api/auth/accept-invite', link)
      .then((r) => {
        setEmail(r.email);
        setStage('password');
      })
      .catch((e) => {
        setError((e as Error).message);
        setStage('error');
      });
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pw !== pw2) return setError('Passwords do not match');
    setBusy(true);
    try {
      await api.post('/api/auth/password', { password: pw });
      setStage('done');
      setTimeout(onDone, 900);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ambient" />
      <div style={{ position: 'relative', zIndex: 1, height: '100%', display: 'grid', placeItems: 'center', padding: 16 }}>
        <div className="card glow stack" style={{ width: 'min(400px, 100%)', padding: 28 }}>
          <div style={{ display: 'grid', placeItems: 'center' }}>
            <NexusCore state={stage === 'error' ? 'error' : stage === 'checking' ? 'thinking' : 'idle'} size={60} />
          </div>
          <div style={{ textAlign: 'center' }}>
            <h1 style={{ letterSpacing: '0.18em' }}>NEXUS</h1>
            <p className="muted" style={{ marginTop: 4 }}>The Creator Loom · Social Media workspace</p>
          </div>
          {stage === 'checking' && <p className="muted" style={{ textAlign: 'center' }}>Checking your invitation…</p>}
          {stage === 'error' && (
            <>
              <div className="banner red">{error}</div>
              <p className="faint" style={{ fontSize: 12 }}>Invitation links work once and expire. Ask the owner to resend yours.</p>
            </>
          )}
          {stage === 'password' && (
            <form className="stack" onSubmit={save}>
              <p className="muted">Welcome{email ? `, ${email}` : ''}. Choose your password to finish setting up your account.</p>
              <label className="field">
                New password
                <input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
              </label>
              <label className="field">
                Confirm password
                <input className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
              </label>
              <p className="faint" style={{ fontSize: 11.5 }}>At least 10 characters, with letters and a number.</p>
              {error && <div className="banner red">{error}</div>}
              <button className="btn primary" disabled={busy} type="submit">
                {busy ? 'Saving…' : 'Set password and continue'}
              </button>
            </form>
          )}
          {stage === 'done' && <div className="banner green">Password saved. Opening your workspace…</div>}
        </div>
      </div>
    </>
  );
}
