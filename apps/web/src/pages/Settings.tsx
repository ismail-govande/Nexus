import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '../api';
import { Card, Chip, Empty, ErrorBox, label, Loading, STATE_TONE, usePoll, useToast } from '../components/ui';
import type { User } from '../App';

type Integration = { key: string; name: string; purpose: string; phase: number; state: string; detail: string; lastSuccessAt: string | null; lastError: string | null; setup: string[]; canTest: boolean };
type Execution = { id: string; scheduled_for: string | null; trigger: string; status: string; task_id: string | null; error: string | null; created_at: string; finished_at: string | null; summary: { qualified?: number; target?: number } | null };
type Automation = { id: string; name: string; description: string; cron: string; timezone: string; enabled: number; nextRun: string | null; scheduled: boolean; executions: Execution[] };
type Approval = { id: string; action: string; target: string | null; summary: string; requested_by: string; status: string; decided_at: string | null; created_at: string };
type Memory = { id: string; kind: string; content: string; source: string; created_at: string };
type Audit = { id: number; at: string; actor: string; action: string; target: string | null; outcome: string };
type Weights = { active: number; industry: number; noWebsite: number; presence: number; contact: number; opportunity: number };

const TABS = ['Integrations', 'Automations', 'Lead scoring', 'Approvals', 'Memory', 'Data & security'] as const;
const WEIGHT_LABEL: Record<keyof Weights, string> = {
  active: 'Evidence the business is active',
  industry: 'Industry fit (priority industries)',
  noWebsite: 'No official website found',
  presence: 'Social / listing presence',
  contact: 'Reachable contact route',
  opportunity: 'Website opportunity strength',
};

export function Settings({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Integrations');
  const toast = useToast();
  const signOut = async () => {
    try {
      await api.post('/api/auth/logout');
    } finally {
      onSignOut();
    }
  };
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">System</span>
          <h1 style={{ marginTop: 8 }}>Settings</h1>
          <p>
            Signed in as <b>{user.username}</b> ({user.role}). Secrets live only in the local <code className="k">.env</code> file — never in this interface, the database or NEXUS memory.
          </p>
        </div>
        <button className="btn" onClick={() => signOut().catch((e) => toast(String(e), 'error'))}>
          Sign out
        </button>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'Integrations' && <Integrations />}
      {tab === 'Automations' && <Automations />}
      {tab === 'Lead scoring' && <Scoring />}
      {tab === 'Approvals' && <Approvals />}
      {tab === 'Memory' && <MemoryTab />}
      {tab === 'Data & security' && <DataTab />}
    </div>
  );
}

function Integrations() {
  const ints = usePoll(() => api.get<Integration[]>('/api/integrations'), 0);
  const [testing, setTesting] = useState<string | null>(null);
  const toast = useToast();
  const test = async (key: string) => {
    setTesting(key);
    try {
      const r = await api.post<Integration>(`/api/integrations/${key}/test`);
      toast(`${r.name}: ${label(r.state)}`, r.state === 'connected' ? 'ok' : 'error');
      ints.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setTesting(null);
    }
  };
  if (!ints.data) return ints.error ? <ErrorBox error={ints.error} retry={ints.reload} /> : <Loading />;
  return (
    <div className="grid-2">
      {ints.data.map((i) => (
        <Card key={i.key}>
          <div className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3>{i.name}</h3>
              <Chip tone={STATE_TONE[i.state]} dot>
                {i.state === 'not_built' ? `phase ${i.phase}` : label(i.state)}
              </Chip>
            </div>
            <p className="muted" style={{ fontSize: 12.5 }}>
              {i.purpose}
            </p>
            <p style={{ fontSize: 12.5 }}>{i.detail}</p>
            {i.lastError && i.state !== 'connected' && (
              <p style={{ fontSize: 12, color: '#ff8a93', overflowWrap: 'anywhere' }}>Last error: {i.lastError}</p>
            )}
            {i.lastSuccessAt && <span className="faint" style={{ fontSize: 11.5 }}>Last successful test: {fmtDateTime(i.lastSuccessAt)}</span>}
            {i.setup.length > 0 && i.state !== 'connected' && (
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-2)', lineHeight: 1.7 }}>
                {i.setup.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            )}
            {i.canTest && (
              <div>
                <button className="btn sm" onClick={() => test(i.key)} disabled={testing === i.key}>
                  {testing === i.key ? 'Testing…' : 'Test connection'}
                </button>
              </div>
            )}
          </div>
        </Card>
      ))}
    </div>
  );
}

function Automations() {
  const autos = usePoll(() => api.get<Automation[]>('/api/automations'), 10000);
  const [cron, setCron] = useState<Record<string, string>>({});
  const toast = useToast();
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg, 'ok');
      autos.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  if (!autos.data) return autos.error ? <ErrorBox error={autos.error} retry={autos.reload} /> : <Loading />;
  return (
    <div className="stack">
      <div className="banner blue">
        Schedules run inside the NEXUS backend. If the backend is not running at the scheduled time, the run is recorded as <b>missed</b> and can be retried — NEXUS never claims a run happened without an execution
        record. To keep it running after login, see <code className="k">docs/SERVICE.md</code>.
      </div>
      {autos.data.map((a) => (
        <Card key={a.id} title={a.name} action={<Chip tone={a.enabled ? (a.scheduled ? 'green' : 'amber') : undefined} dot>{a.enabled ? (a.scheduled ? 'scheduled' : 'enabled · backend not scheduling') : 'paused'}</Chip>}>
          <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
            {a.description}
          </p>
          <div className="row wrap" style={{ marginBottom: 12 }}>
            <label className="field" style={{ width: 200 }}>
              Cron ({a.timezone})
              <input className="input" value={cron[a.id] ?? a.cron} onChange={(e) => setCron({ ...cron, [a.id]: e.target.value })} />
            </label>
            <button className="btn sm" style={{ alignSelf: 'flex-end' }} disabled={!cron[a.id] || cron[a.id] === a.cron} onClick={() => act(() => api.patch(`/api/automations/${a.id}`, { cron: cron[a.id] }), 'Schedule updated')}>
              Save schedule
            </button>
            <button className="btn sm" style={{ alignSelf: 'flex-end' }} onClick={() => act(() => api.patch(`/api/automations/${a.id}`, { enabled: !a.enabled }), a.enabled ? 'Paused' : 'Enabled')}>
              {a.enabled ? 'Pause' : 'Enable'}
            </button>
            <button className="btn sm primary" style={{ alignSelf: 'flex-end' }} onClick={() => act(() => api.post(`/api/automations/${a.id}/run`), 'Run started')}>
              Run now
            </button>
            <span className="faint" style={{ alignSelf: 'flex-end', fontSize: 12 }}>
              Next run: {a.nextRun ? fmtDateTime(a.nextRun) : '—'}
            </span>
          </div>
          <div className="section-title">Execution history</div>
          {a.executions.length ? (
            <div className="table-wrap" style={{ maxHeight: 280 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Trigger</th>
                    <th>Scheduled for</th>
                    <th>Status</th>
                    <th>Result</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {a.executions.map((e) => (
                    <tr key={e.id}>
                      <td className="faint">{fmtDateTime(e.created_at)}</td>
                      <td>{e.trigger}</td>
                      <td className="faint">{fmtDateTime(e.scheduled_for)}</td>
                      <td>
                        <Chip tone={STATE_TONE[e.status]} dot>
                          {e.status}
                        </Chip>
                      </td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {e.error ?? (e.summary?.qualified !== undefined ? `${e.summary.qualified}/${e.summary.target} qualified` : '')}
                      </td>
                      <td>
                        {['missed', 'failed'].includes(e.status) && (
                          <button className="btn sm" onClick={() => act(() => api.post(`/api/automations/executions/${e.id}/retry`), 'Retry started')}>
                            Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <span className="faint">No executions yet.</span>
          )}
        </Card>
      ))}
    </div>
  );
}

function Scoring() {
  const w = usePoll(() => api.get<Weights>('/api/settings/scoring'), 0);
  const [draft, setDraft] = useState<Weights | null>(null);
  const toast = useToast();
  useEffect(() => {
    if (w.data) setDraft(w.data);
  }, [w.data]);
  if (!draft) return <Loading />;
  const sum = Object.values(draft).reduce((a, b) => a + b, 0);
  const save = async () => {
    try {
      await api.put('/api/settings/scoring', draft);
      toast('Scoring weights saved. They apply to newly researched leads.', 'ok');
      w.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <Card title="Lead scoring weights">
      <p className="muted" style={{ fontSize: 12.5, marginBottom: 14 }}>
        A 100-point internal ranking used to order leads. It is not a prediction that a business will buy. Weights must add up to 100.
      </p>
      <div className="weights" style={{ maxWidth: 520 }}>
        {(Object.keys(WEIGHT_LABEL) as (keyof Weights)[]).map((k) => (
          <div key={k} style={{ display: 'contents' }}>
            <span>{WEIGHT_LABEL[k]}</span>
            <input className="input" type="number" min={0} max={100} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) || 0 })} aria-label={WEIGHT_LABEL[k]} />
          </div>
        ))}
        <b>Total</b>
        <b style={{ textAlign: 'right', color: sum === 100 ? '#a6dbb9' : '#ff8a93' }}>{sum}</b>
      </div>
      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn primary" disabled={sum !== 100} onClick={save}>
          Save weights
        </button>
        <button className="btn ghost" onClick={() => setDraft({ active: 20, industry: 20, noWebsite: 25, presence: 10, contact: 10, opportunity: 15 })}>
          Reset to defaults
        </button>
      </div>
    </Card>
  );
}

function Approvals() {
  const ap = usePoll(() => api.get<Approval[]>('/api/approvals'), 5000);
  const toast = useToast();
  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      await api.post(`/api/approvals/${id}/decision`, { decision });
      toast(`Request ${decision}`, 'ok');
      ap.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  if (!ap.data) return <Loading />;
  return (
    <Card title="Approval queue">
      <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
        Calls, emails, WhatsApp messages, proposals, publishing and anything irreversible must be approved here first. Each approval is bound to the exact payload and can be used once. Agents and NEXUS cannot approve on
        your behalf.
      </p>
      {!ap.data.length ? (
        <Empty title="Nothing waiting for approval">Outreach arrives in Phase 4 — until then no agent can request external actions.</Empty>
      ) : (
        ap.data.map((a) => (
          <div key={a.id} className="list-row">
            <div className="grow">
              <div>{a.summary}</div>
              <div className="faint" style={{ fontSize: 11.5 }}>
                {a.action} · requested by {a.requested_by} · {fmtDateTime(a.created_at)}
              </div>
            </div>
            {a.status === 'pending' ? (
              <div className="row">
                <button className="btn sm danger" onClick={() => decide(a.id, 'rejected')}>
                  Reject
                </button>
                <button className="btn sm primary" onClick={() => decide(a.id, 'approved')}>
                  Approve
                </button>
              </div>
            ) : (
              <Chip tone={a.status === 'approved' || a.status === 'consumed' ? 'green' : a.status === 'rejected' ? 'red' : undefined}>{a.status}</Chip>
            )}
          </div>
        ))
      )}
    </Card>
  );
}

function MemoryTab() {
  const mem = usePoll(() => api.get<Memory[]>('/api/memory'), 0);
  const [kind, setKind] = useState('fact');
  const [content, setContent] = useState('');
  const toast = useToast();
  const add = async () => {
    try {
      await api.post('/api/memory', { kind, content });
      setContent('');
      toast('Saved to NEXUS memory', 'ok');
      mem.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const del = async (id: string) => {
    try {
      await api.del(`/api/memory/${id}`);
      mem.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <Card title="Business memory">
      <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
        Facts, decisions and preferences NEXUS keeps across conversations. Anything that looks like a password, key or token is refused.
      </p>
      <div className="row" style={{ marginBottom: 14 }}>
        <select className="input" style={{ width: 140 }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Memory kind">
          <option value="fact">fact</option>
          <option value="decision">decision</option>
          <option value="preference">preference</option>
          <option value="context">context</option>
        </select>
        <input className="input" placeholder="e.g. Prefer architecture firms in Texas this month" value={content} onChange={(e) => setContent(e.target.value)} />
        <button className="btn" disabled={content.trim().length < 3} onClick={add}>
          Remember
        </button>
      </div>
      {!mem.data ? (
        <Loading />
      ) : !mem.data.length ? (
        <Empty title="Nothing remembered yet" />
      ) : (
        mem.data.map((m) => (
          <div key={m.id} className="list-row">
            <Chip>{m.kind}</Chip>
            <span className="grow">{m.content}</span>
            <span className="faint" style={{ fontSize: 11 }}>
              {m.source.replace(/^user:.*/, 'you')} · {fmtDateTime(m.created_at)}
            </span>
            <button className="icon-btn" aria-label="Forget" title="Forget" onClick={() => del(m.id)}>
              ×
            </button>
          </div>
        ))
      )}
    </Card>
  );
}

function DataTab() {
  const audit = usePoll(() => api.get<Audit[]>('/api/audit'), 10000);
  const [backing, setBacking] = useState(false);
  const toast = useToast();
  const backup = async () => {
    setBacking(true);
    try {
      const r = await api.post<{ file: string }>('/api/data/backup');
      toast(`Backup written to ${r.file}`, 'ok');
      audit.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBacking(false);
    }
  };
  return (
    <div className="stack">
      <div className="grid-2">
        <Card title="Backup">
          <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
            Writes a consistent copy of the local SQLite database to <code className="k">data/backups/</code>. Restore with <code className="k">npm run setup -- --restore &lt;file&gt;</code> while NEXUS is stopped.
          </p>
          <button className="btn" onClick={backup} disabled={backing}>
            {backing ? 'Backing up…' : 'Back up now'}
          </button>
        </Card>
        <Card title="Security model">
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.75, color: 'var(--text-2)' }}>
            <li>Backend listens on 127.0.0.1 only; unknown Host headers are rejected.</li>
            <li>httpOnly, SameSite=Strict session cookie; only its SHA-256 hash is stored.</li>
            <li>Passwords hashed with scrypt; repeated failed sign-ins are rate-limited.</li>
            <li>Role-based permissions for people and agents; external actions need single-use, payload-bound approvals.</li>
            <li>Everything below is recorded in the audit log, with secrets redacted.</li>
          </ul>
        </Card>
      </div>
      <Card title="Audit log">
        {!audit.data ? (
          <Loading />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Outcome</th>
                </tr>
              </thead>
              <tbody>
                {audit.data.map((a) => (
                  <tr key={a.id}>
                    <td className="faint">{fmtDateTime(a.at)}</td>
                    <td>{a.actor}</td>
                    <td>{a.action}</td>
                    <td className="muted" style={{ overflowWrap: 'anywhere' }}>
                      {a.target ?? ''}
                    </td>
                    <td>
                      <Chip tone={a.outcome === 'ok' ? 'green' : 'red'}>{a.outcome}</Chip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
