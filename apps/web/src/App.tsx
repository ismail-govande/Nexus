import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import { api, setUnauthorizedHandler } from './api';
import { Loading } from './components/ui';
import { AuthScreen } from './pages/Auth';
import { Dashboard } from './pages/Dashboard';
import { Assistant } from './pages/Assistant';
import { Agents } from './pages/Agents';
import { LeadGeneration } from './pages/LeadGeneration';
import { LeadDatabase } from './pages/LeadDatabase';
import { Settings } from './pages/Settings';
import { PhasePage } from './pages/PhasePage';
import { Roadmap } from './pages/Roadmap';
import { AcceptInvite } from './pages/AcceptInvite';
import { Team } from './pages/Team';
import { PublishedHistory, SocialContent, Workspace } from './pages/Social';

export type User = { id: string; username: string; role: string; email?: string };
const ROLE_LABEL: Record<string, string> = { owner: 'Owner', social_media_manager: 'Social Media Manager' };

type NavItem = { key: string; label: string; phase?: number; group: string };
/** `phase` marks a module that is not built yet (phase numbers follow docs/FUTURE_ROADMAP.md and the Roadmap page). */
export const NAV: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', group: 'Command' },
  { key: 'assistant', label: 'NEXUS Assistant', group: 'Command' },
  { key: 'agents', label: 'Agents', group: 'Command' },
  { key: 'lead-generation', label: 'Daily Lead Generation', group: 'Sales' },
  { key: 'leads', label: 'Lead Database', group: 'Sales' },
  { key: 'research', label: 'Business Research', phase: 4, group: 'Sales' },
  { key: 'audits', label: 'Website Audits', phase: 4, group: 'Sales' },
  { key: 'intelligence', label: 'Sales Intelligence', phase: 4, group: 'Sales' },
  { key: 'calling', label: 'AI Calling', phase: 6, group: 'Outreach' },
  { key: 'whatsapp', label: 'WhatsApp', phase: 6, group: 'Outreach' },
  { key: 'email', label: 'Cold Email', phase: 6, group: 'Outreach' },
  { key: 'proposals', label: 'Proposals', phase: 4, group: 'Outreach' },
  { key: 'crm', label: 'CRM', phase: 4, group: 'Outreach' },
  { key: 'social', label: 'Social Media', group: 'Studio' },
  { key: 'content', label: 'Content Production', phase: 9, group: 'Studio' },
  { key: 'projects', label: 'Projects', phase: 4, group: 'Studio' },
  { key: 'assistant-personal', label: 'Personal Assistant', phase: 8, group: 'You' },
  { key: 'analytics', label: 'Analytics', phase: 10, group: 'You' },
  { key: 'users', label: 'Team & Access', group: 'You' },
  { key: 'roadmap', label: 'Roadmap', group: 'You' },
  { key: 'settings', label: 'Settings', group: 'You' },
];

/** The Social Media Manager's whole app: nothing else is reachable (the backend and the database refuse it too). */
export const NAV_SMM: NavItem[] = [
  { key: 'workspace', label: 'My content', group: 'Social media' },
  { key: 'published', label: 'Published history', group: 'Social media' },
];

function useRoute(): [string, (r: string) => void] {
  const read = () => window.location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [route, (r) => (window.location.hash = `#/${r}`)];
}

export function App() {
  const [state, setState] = useState<{ loading: boolean; setupRequired: boolean; user: User | null; offline: boolean; mode: 'local' | 'supabase'; notice: string | null }>({ loading: true, setupRequired: false, user: null, offline: false, mode: 'local', notice: null });
  const [route, go] = useRoute();
  const [prefill, setPrefill] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [route]);

  const refresh = useCallback(async () => {
    try {
      const s = await api.get<{ setupRequired: boolean; user: User | null; mode?: 'local' | 'supabase'; notice?: string }>('/api/auth/state');
      setState({ loading: false, setupRequired: s.setupRequired, user: s.user, offline: false, mode: s.mode ?? 'local', notice: s.notice ?? null });
    } catch {
      setState((p) => ({ ...p, loading: false, offline: true }));
    }
  }, []);
  useEffect(() => {
    refresh();
    setUnauthorizedHandler(() => setState((p) => ({ ...p, user: null })));
  }, [refresh]);

  // The invitation email lands here (a real path, so Supabase's #access_token fragment doesn't clash with #/routes)
  if (window.location.pathname === '/accept-invite')
    return (
      <AcceptInvite
        onDone={() => {
          window.history.replaceState(null, '', '/#/workspace');
          refresh();
        }}
      />
    );
  if (state.loading) return <Splash />;
  if (state.offline)
    return (
      <Splash>
        <p className="muted">The NEXUS backend isn’t reachable.</p>
        <p className="faint">
          Start it with <code className="k">npm run backend</code> in the project folder, then retry.
        </p>
        <button className="btn primary" onClick={refresh}>
          Retry
        </button>
      </Splash>
    );
  if (!state.user) return <AuthScreen setup={state.setupRequired} onDone={refresh} mode={state.mode} notice={state.notice} />;
  const isSmm = state.user.role === 'social_media_manager';
  const nav = isSmm ? NAV_SMM : NAV;
  const signOut = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    window.location.hash = '#/';
    refresh();
  };

  const askNexus = (text: string) => {
    setPrefill(text);
    go('assistant');
  };
  const page = (() => {
    const base = route.split('/')[0];
    if (isSmm) return base === 'published' ? <PublishedHistory /> : <Workspace name={state.user!.username.split('@')[0]} />;
    switch (base) {
      case 'users':
        return <Team />;
      case 'social':
        return <SocialContent />;
      case 'dashboard':
        return <Dashboard user={state.user} go={go} ask={askNexus} />;
      case 'assistant':
        return <Assistant prefill={prefill} clearPrefill={() => setPrefill(null)} />;
      case 'agents':
        return <Agents />;
      case 'lead-generation':
        return <LeadGeneration go={go} />;
      case 'leads':
        return <LeadDatabase />;
      case 'roadmap':
        return <Roadmap />;
      case 'settings':
        return <Settings user={state.user} onSignOut={refresh} />;
      default: {
        const item = NAV.find((n) => n.key === base);
        return item ? <PhasePage item={item} /> : <Dashboard user={state.user} go={go} ask={askNexus} />;
      }
    }
  })();
  const current = isSmm && !['workspace', 'published'].includes(route.split('/')[0]) ? 'workspace' : route.split('/')[0];
  let lastGroup = '';
  return (
    <>
      <div className="ambient" />
      <div className="titlebar" />
      <button className="btn sm menu-btn" aria-label="Open navigation" onClick={() => setNavOpen(true)}>
        Menu
      </button>
      <div className={`nav-scrim ${navOpen ? 'on' : ''}`} onClick={() => setNavOpen(false)} />
      <div className="app">
        <nav className={`sidebar ${navOpen ? 'open' : ''}`} aria-label="Main navigation">
          <div className="brand">
            <img src="./logo.png" alt="" />
            <span>
              <b>NEXUS</b>
              <small>The Creator Loom AI Operating System</small>
            </span>
          </div>
          {nav.map((n) => {
            const head = n.group !== lastGroup ? <div className="nav-group">{n.group}</div> : null;
            lastGroup = n.group;
            return (
              <div key={n.key}>
                {head}
                <button className={`nav-item ${current === n.key ? 'active' : ''}`} onClick={() => go(n.key)}>
                  <span>{n.label}</span>
                  {n.phase ? (
                    <span className="phase" title={`Coming in Phase ${n.phase} — not built yet`}>
                      P{n.phase}
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })}
          <div className="sidebar-foot">
            <span>
              Signed in as <b style={{ color: 'var(--text-2)' }}>{state.user.username}</b> · {ROLE_LABEL[state.user.role] ?? state.user.role}
            </span>
            <button className="btn sm ghost" style={{ justifySelf: 'start' }} onClick={signOut}>
              Sign out
            </button>
            <span>{['127.0.0.1', 'localhost'].includes(window.location.hostname) ? 'Local only · 127.0.0.1' : window.location.hostname}</span>
          </div>
        </nav>
        <main className="main">
          <AnimatePresence mode="wait">
            <motion.div key={current} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}>
              {page}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </>
  );
}

function Splash({ children }: { children?: React.ReactNode }) {
  return (
    <>
      <div className="ambient" />
      <div className="titlebar" />
      <div style={{ position: 'relative', zIndex: 1, height: '100%', display: 'grid', placeItems: 'center' }}>
        <div className="stack" style={{ justifyItems: 'center', textAlign: 'center' }}>
          <img src="./logo.png" alt="" width={56} height={56} />
          <h1 style={{ letterSpacing: '0.2em' }}>NEXUS</h1>
          <p className="faint" style={{ marginTop: -6 }}>Your Intelligence. Your Agents. Your Command Centre.</p>
          {children ?? <Loading label="Starting…" />}
        </div>
      </div>
    </>
  );
}
