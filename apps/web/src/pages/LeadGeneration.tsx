import { useState } from 'react';
import { api, fmtDateTime } from '../api';
import { Markdown } from '../components/Markdown';
import { Card, Chip, Drawer, Empty, ErrorBox, Loading, Progress, STATE_TONE, Stat, usePoll, useToast } from '../components/ui';
import { TaskDrawer } from './Agents';

type Run = {
  id: string;
  kind: string;
  run_date: string;
  target: number;
  status: string;
  provider: string;
  researched: number;
  qualified: number;
  no_website: number;
  social_only: number;
  excluded_website: number;
  uncertain: number;
  duplicates: number;
  rejected_invalid: number;
  batches: number;
  task_id: string | null;
  report_md_path: string | null;
  csv_path: string | null;
  notes: string | null;
  started_at: string;
  finished_at: string | null;
};
type Stats = {
  date: string;
  target: number;
  qualifiedToday: number;
  researchedToday: number;
  totals: Record<string, number>;
  runs: Run[];
  coverage: { states: { country: string; state: string; times: number; qualified: number; last: string }[]; industries: { industry: string; times: number; qualified: number }[] };
};
type Options = { industries: string[]; usStates: string[]; secondaryCountries: string[]; target: number; primaryCountry: string };
type Integration = { key: string; state: string; detail: string };
type Automation = { id: string; name: string; cron: string; timezone: string; enabled: number; nextRun: string | null; lastExecution: { status: string; created_at: string } | null };
type Task = { id: string; status: string; progress: number; progress_label: string | null; kind: string; title: string };

const STEPS = [
  ['Choose markets', 'Least-researched US states, cities and priority industries first; never repeats a business already researched.'],
  ['Web research', 'Claude searches maps listings, directories and social profiles for real, active businesses.'],
  ['Validate', 'Every candidate must have name, location, active-business evidence, ≥1 contact route and cited sources.'],
  ['De-duplicate', 'Name + city, phone, Instagram and Facebook are matched against everything already in the database.'],
  ['Verify website status', 'Independent verifier: probes likely domains (DNS + homepage match), re-checks sources, looks for contradictions. Social pages and listings are not websites.'],
  ['Score', 'Configurable 100-point internal ranking (Settings → Scoring).'],
  ['Save & report', 'Qualified leads go to the CRM with sources and evidence; uncertain and website-found businesses are kept separately. Markdown, JSON and CSV report.'],
];

export function LeadGeneration({ go }: { go: (r: string) => void }) {
  const stats = usePoll(() => api.get<Stats>('/api/leads/stats'), 5000);
  const opts = usePoll(() => api.get<Options>('/api/leads/options'), 0);
  const ints = usePoll(() => api.get<Integration[]>('/api/integrations'), 15000);
  const autos = usePoll(() => api.get<Automation[]>('/api/automations'), 15000);
  const tasks = usePoll(() => api.get<Task[]>('/api/tasks?limit=10'), 3000);
  const [target, setTarget] = useState(20);
  const [states, setStates] = useState<string[]>([]);
  const [industries, setIndustries] = useState<string[]>([]);
  const [cities, setCities] = useState('');
  const [secondary, setSecondary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [report, setReport] = useState<{ id: string; text: string } | null>(null);
  const toast = useToast();

  const llm = ints.data?.filter((i) => i.key === 'claude-code' || i.key === 'anthropic-api');
  const llmOk = llm?.some((i) => i.state === 'connected');
  const running = tasks.data?.find((t) => t.kind.startsWith('leads.') && ['queued', 'running'].includes(t.status));
  const daily = autos.data?.find((a) => a.id === 'daily-lead-generation');

  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const start = async () => {
    setBusy(true);
    try {
      const t = await api.post<{ id: string }>('/api/leads/run', {
        target,
        states,
        industries,
        cities: cities
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean),
        includeSecondary: secondary,
      });
      toast('Lead Hunter started', 'ok');
      setTaskId(t.id);
      tasks.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const openReport = async (id: string) => {
    try {
      setReport({ id, text: await api.text(`/api/leads/runs/${id}/report`) });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  if (stats.loading && !stats.data) return <Loading />;
  if (stats.error && !stats.data) return <ErrorBox error={stats.error} retry={stats.reload} />;
  const s = stats.data!;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Phase 2 · Lead Hunter</span>
          <h1 style={{ marginTop: 8 }}>Daily Lead Generation</h1>
          <p>
            Every day at 9:00 AM ({daily?.timezone ?? 'Asia/Kolkata'}) NEXUS looks for {s.target} real, active businesses — USA first — with <b>no official website found during research</b>. It never pads the list: if fewer
            than {s.target} pass verification, the report says so.
          </p>
        </div>
        <div className="row">
          <a className="btn" href="/api/leads/export.csv" download>
            Export CSV
          </a>
          <button className="btn" onClick={() => go('leads')}>
            Lead database
          </button>
        </div>
      </div>

      {ints.data && !llmOk && (
        <div className="banner">
          <b>Automated research is offline:</b> NEXUS needs Claude to search the web. Sign in with <code className="k">claude auth login</code> in Terminal (or add <code className="k">ANTHROPIC_API_KEY</code> to <code className="k">.env</code>), then test the
          connection in Settings → Integrations. Until then, a run will fail with a clear error instead of producing anything. Research done elsewhere can be imported through the same verification pipeline with{' '}
          <code className="k">npm run leads:import -- file.json</code>.
        </div>
      )}

      <div className="grid-4">
        <Card glow>
          <Stat n={`${s.qualifiedToday}/${s.target}`} label="Qualified today" />
          <div style={{ marginTop: 10 }}>
            <Progress value={s.qualifiedToday / s.target} />
          </div>
        </Card>
        <Card>
          <Stat n={s.researchedToday} label="Businesses researched today" />
        </Card>
        <Card>
          <Stat n={s.totals.qualified} label="Qualified in CRM (all time)" />
        </Card>
        <Card>
          <Stat n={daily?.nextRun ? fmtDateTime(daily.nextRun) : daily ? 'paused' : '—'} label="Next scheduled run" />
          <span className="faint" style={{ fontSize: 11.5 }}>
            Last: {daily?.lastExecution ? `${daily.lastExecution.status} · ${fmtDateTime(daily.lastExecution.created_at)}` : 'never run'}
          </span>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Run research now">
          {running ? (
            <div className="stack" style={{ gap: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span>{running.title}</span>
                <Chip tone="blue" dot>
                  {running.status}
                </Chip>
              </div>
              <Progress value={running.progress} />
              <span className="faint">{running.progress_label ?? 'Starting…'}</span>
              <button className="btn" onClick={() => setTaskId(running.id)}>
                Open live log
              </button>
            </div>
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              <label className="field">
                Qualified leads to find
                <input className="input" type="number" min={1} max={100} value={target} onChange={(e) => setTarget(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} />
              </label>
              <div className="field">
                US states (none selected = least-researched first)
                <div className="row wrap">
                  {(opts.data?.usStates ?? []).map((st) => (
                    <button key={st} type="button" className={`btn sm ${states.includes(st) ? 'primary' : 'ghost'}`} onClick={() => toggle(states, setStates, st)}>
                      {st}
                    </button>
                  ))}
                </div>
              </div>
              <label className="field">
                Specific cities (optional, comma-separated)
                <input className="input" placeholder="e.g. Austin, San Diego" value={cities} onChange={(e) => setCities(e.target.value)} />
              </label>
              <div className="field">
                Industries (none selected = rotate through all priority industries)
                <div className="row wrap">
                  {(opts.data?.industries ?? []).map((ind) => (
                    <button key={ind} type="button" className={`btn sm ${industries.includes(ind) ? 'primary' : 'ghost'}`} onClick={() => toggle(industries, setIndustries, ind)}>
                      {ind}
                    </button>
                  ))}
                </div>
              </div>
              <label className="row" style={{ fontSize: 12.5 }}>
                <input type="checkbox" checked={secondary} onChange={(e) => setSecondary(e.target.checked)} /> Include secondary markets ({opts.data?.secondaryCountries.join(', ')})
              </label>
              <button className="btn primary" onClick={start} disabled={busy}>
                {busy ? 'Starting…' : `Find ${target} qualified leads`}
              </button>
            </div>
          )}
        </Card>
        <Card title="How every lead is verified">
          <div className="pipeline">
            {STEPS.map(([t, d], i) => (
              <div key={t} className="step done" title={d}>
                <i>{i + 1}</i>
                <div>
                  <div>{t}</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>
                    {d}
                  </div>
                </div>
                <span />
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card title="Runs" action={<span className="faint">Each run keeps its own report, CSV and counts</span>}>
        {!s.runs.length ? (
          <Empty title="No lead runs yet">Start one above, or wait for the 9:00 AM schedule.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Kind</th>
                  <th>Status</th>
                  <th>Qualified</th>
                  <th>Researched</th>
                  <th>Website found</th>
                  <th>Uncertain</th>
                  <th>Duplicates</th>
                  <th>Invalid</th>
                  <th>Source</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.runs.map((r) => (
                  <tr key={r.id}>
                    <td className="faint">{fmtDateTime(r.started_at)}</td>
                    <td>{r.kind}</td>
                    <td>
                      <Chip tone={STATE_TONE[r.status]} dot>
                        {r.status}
                      </Chip>
                    </td>
                    <td>
                      <b>{r.qualified}</b>/{r.target}
                    </td>
                    <td>{r.researched}</td>
                    <td>{r.excluded_website}</td>
                    <td>{r.uncertain}</td>
                    <td>{r.duplicates}</td>
                    <td>{r.rejected_invalid}</td>
                    <td className="faint" style={{ maxWidth: 180 }}>
                      {r.provider}
                    </td>
                    <td>
                      <div className="row">
                        {r.task_id && (
                          <button className="btn sm ghost" onClick={() => setTaskId(r.task_id)}>
                            Log
                          </button>
                        )}
                        <button className="btn sm ghost" onClick={() => openReport(r.id)} disabled={!r.report_md_path}>
                          Report
                        </button>
                        <button className="btn sm" onClick={() => go(`leads/run=${r.id}`)}>
                          Leads
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="grid-2">
        <Card title="Geographic coverage">
          {s.coverage.states.length ? (
            s.coverage.states.slice(0, 12).map((c) => (
              <div key={`${c.country}-${c.state}`} className="list-row">
                <span className="grow">
                  {c.state}, {c.country}
                </span>
                <span className="faint">
                  {c.times} searches · {c.qualified} qualified
                </span>
              </div>
            ))
          ) : (
            <Empty title="No coverage yet" />
          )}
        </Card>
        <Card title="Industry coverage">
          {s.coverage.industries.length ? (
            s.coverage.industries.slice(0, 12).map((c) => (
              <div key={c.industry} className="list-row">
                <span className="grow">{c.industry}</span>
                <span className="faint">
                  {c.times} searches · {c.qualified} qualified
                </span>
              </div>
            ))
          ) : (
            <Empty title="No coverage yet" />
          )}
        </Card>
      </div>

      <TaskDrawer id={taskId} onClose={() => setTaskId(null)} onChange={stats.reload} />
      <Drawer open={!!report} onClose={() => setReport(null)}>
        <div className="drawer-head">
          <div>
            <span className="eyebrow">Lead report</span>
            <h2 style={{ marginTop: 6 }}>Run {report?.id}</h2>
          </div>
          <button className="btn sm" onClick={() => setReport(null)}>
            Close
          </button>
        </div>
        <div className="drawer-body">
          <div className="msg assistant" style={{ maxWidth: 'none' }}>
            <Markdown text={report?.text ?? ''} />
          </div>
        </div>
      </Drawer>
    </div>
  );
}
