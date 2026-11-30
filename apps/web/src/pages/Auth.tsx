import { motion } from 'motion/react';
import { useState } from 'react';
import { api } from '../api';
import { NexusCore } from '../components/NexusCore';

export function AuthScreen({ setup, onDone, mode = 'local', notice }: { setup: boolean; onDone: () => void; mode?: 'local' | 'supabase'; notice?: string | null }) {
  const isSb = mode === 'supabase';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setup && password !== confirm) return setError('Passwords do not match');
    setBusy(true);
    try {
      await api.post(setup ? '/api/auth/setup' : '/api/auth/login', isSb ? { email: username, password } : { username, password });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ambient" />
      <div className="titlebar" />
      <div style={{ position: 'relative', zIndex: 1, height: '100%', display: 'grid', placeItems: 'center' }}>
        <motion.form onSubmit={submit} className="card glow stack" style={{ width: 380, padding: 28 }} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
          <div style={{ display: 'grid', placeItems: 'center' }}>
            <NexusCore state="idle" size={64} />
          </div>
          <div style={{ textAlign: 'center' }}>
            <h1 style={{ letterSpacing: '0.18em' }}>NEXUS</h1>
            <p className="muted" style={{ marginTop: 4 }}>
              {setup ? 'Create the owner account. It is stored on this computer, never in the browser.' : 'Your Intelligence. Your Agents. Your Command Centre.'}
            </p>
          </div>
          {notice && !error && <div className="banner">{notice}</div>}
          <label className="field">
            {isSb ? 'Email' : 'Username'}
            <input className="input" type={isSb ? 'email' : 'text'} autoComplete={isSb ? 'email' : 'username'} value={username} onChange={(e) => setUsername(e.target.value)} required />
          </label>
          <label className="field">
            Password
            <input className="input" type="password" autoComplete={setup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {setup && (
            <>
              <label className="field">
                Confirm password
                <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
              </label>
              <p className="faint" style={{ fontSize: 11.5 }}>
                At least 10 characters with letters and a number. Stored as a salted scrypt hash in the local database.
              </p>
            </>
          )}
          {error && <div className="banner red">{error}</div>}
          <button className="btn primary" disabled={busy} type="submit">
            {busy ? 'Please wait…' : setup ? 'Create owner account' : 'Sign in'}
          </button>
        </motion.form>
      </div>
    </>
  );
}
