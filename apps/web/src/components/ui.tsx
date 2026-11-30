import { AnimatePresence, motion } from 'motion/react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export function Card({ title, action, children, glow, className = '', onClick }: { title?: ReactNode; action?: ReactNode; children: ReactNode; glow?: boolean; className?: string; onClick?: () => void }) {
  return (
    <motion.div className={`card ${glow ? 'glow' : ''} ${onClick ? 'click' : ''} ${className}`} onClick={onClick} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}>
      {(title || action) && (
        <div className="card-head">
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          {action}
        </div>
      )}
      {children}
    </motion.div>
  );
}

export function Stat({ n, label, hint }: { n: ReactNode; label: string; hint?: string }) {
  return (
    <div className="stat" title={hint}>
      <span className="n">{n}</span>
      <span className="l">{label}</span>
    </div>
  );
}

export function Chip({ tone, dot, children }: { tone?: 'green' | 'red' | 'amber' | 'blue'; dot?: boolean; children: ReactNode }) {
  return <span className={`chip ${tone ?? ''} ${dot ? 'dot' : ''}`}>{children}</span>;
}

export function Spinner() {
  return <span className="spinner" aria-label="Loading" />;
}

export function Progress({ value }: { value: number }) {
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(value * 100)}>
      <i style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function ErrorBox({ error, retry }: { error: string; retry?: () => void }) {
  return (
    <div className="banner red row" style={{ justifyContent: 'space-between' }}>
      <span>{error}</span>
      {retry && (
        <button className="btn sm" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="row muted">
      <Spinner /> {label}
    </div>
  );
}

export function Drawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="drawer-bg" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.aside className="drawer" initial={{ x: 60, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 60, opacity: 0 }} transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}>
            {children}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

/** Polls `fn` every `ms` while mounted (and once immediately). */
export function usePoll<T>(fn: () => Promise<T>, ms: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const d = await fn();
      if (alive.current) {
        setData(d);
        setError(null);
      }
    } catch (err) {
      if (alive.current) setError((err as Error).message);
    } finally {
      if (alive.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    alive.current = true;
    load();
    const t = ms > 0 ? setInterval(load, ms) : null;
    return () => {
      alive.current = false;
      if (t) clearInterval(t);
    };
  }, [load, ms]);
  return { data, error, loading, reload: load };
}

// ---- Toasts ---------------------------------------------------------------------------------
type Toast = { id: number; text: string; kind: 'ok' | 'error' | '' };
const ToastCtx = createContext<(text: string, kind?: Toast['kind']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast['kind'] = '') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} className={`toast ${t.kind}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

export const STATE_TONE: Record<string, 'green' | 'red' | 'amber' | 'blue' | undefined> = {
  connected: 'green',
  succeeded: 'green',
  qualified: 'green',
  running: 'blue',
  queued: 'blue',
  disconnected: 'amber',
  missing_credentials: 'amber',
  partial: 'amber',
  missed: 'amber',
  uncertain: 'amber',
  error: 'red',
  failed: 'red',
  cancelled: undefined,
  not_built: undefined,
};
export const label = (s: string) => s.replace(/_/g, ' ');
