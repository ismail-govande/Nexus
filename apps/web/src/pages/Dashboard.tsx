import { useState } from 'react';
import { api, fmtDate, fmtDateTime } from '../api';
import { CORE_LABEL, NexusCore, type CoreState } from '../components/NexusCore';
import { Card, Chip, Empty, ErrorBox, label, Loading, Progress, STATE_TONE, Stat, usePoll, useToast } from '../components/ui';
import type { User } from '../App';

type Dash = {
  date: string;
  timezone: string;
  target: number;
  stats: { qualifiedToday: number; researchedToday: number; totals: Record<string, number>; byStage: { stage: string; n: number }[] };
  todaysLeads: { id: string; name: string; industry: string; city: string; state: string; score: number; websiteStatus: string }[];
  topLeads: { id: string; name: string; city: string; state: string; score: number; industry: string }[];
  activeTasks: { id: string; title: string; progress: number; progress_label: string | null; agent_id: string; status: string }[];
  recentTasks: { id: string; title: string; status: string; finished_at: string | null; created_at: string }[];
  pendingApprovals: number;
  followUps: { id: string; name: string; due_date: string; note: string; business_id: string }[];
  integrations: { key: string; name: string; state: string; phase: number }[];
  automations: { id: string; name: string; enabled: boolean; nextRun: string | null; lastExecution: { status: string; created_at: string } | null }[];
  missedExecutions: { id: string; name: string; scheduled_for: string }[];
  activity: { id: number; at: string; actor: string; action: string; target: string | null; outcome: string }[];
};

const QUICK = ["Start today's lead generation", 'Show my top 5 qualified leads', "Give me today's business briefing", 'Show my pipeline', 'Which integrations are connected?'];

export function Dashboard({ user, go, ask }: { user: User; go: (r: string) => void; ask: (t: string) => void }) {
  const { data, error, loading, reload } = usePoll(() => api.get<Dash>('/api/dashboard'), 8000);
  const [text, setText] = useState('');
  const toast = useToast();
  const claude = data?.integrations.filter((i) => i.key === 'claude-code' || i.key === 'anthropic-api').some((i) => i.state === 'connected');
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data) return null;
  const s = data.stats;
  const running = data.activeTasks.length > 0;
  const core: CoreState = running ? 'working' : !claude ? 'offline' : 'idle';

  const retry = async (id: string) => {
    try {
      await api.post(`/api/automations/executions/${id}/retry`);
      toast('Retry started', 'ok');
      reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card glow" style={{ padding: '18px 22px' }}>
        <div className="row" style={{ gap: 16, alignItems: 'center' }}>
          <NexusCore state={core} size={60} />
          <div className="grow">
            <span className="eyebrow">
              NEXUS · {fmtDate(data.date)} · {data.timezone}
            </span>
            <h1 style={{ marginTop: 6 }}>
              {greeting}, {user.username}.
            </h1>
            <p className="muted" style={{ marginTop: 4 }}>
              <b style={{ color: 'var(--text)' }}>{CORE_LABEL[core]}.</b> {running ? `${data.activeTasks.length} agent task${data.activeTasks.length > 1 ? 's' : ''} running.` : 'All agents idle.'} {s.qualifiedToday}/{data.target} qualified leads today.
              {!claude && ' Claude is not connected yet — chat runs in offline command mode.'}
            </p>
          </div>
        </div>
        <form
          className="composer"
          style={{ marginTop: 14 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) ask(text.trim());
          }}
        >
          <input className="input" aria-label="Ask NEXUS" placeholder="Ask NEXUS… e.g. “find 20 architecture firms in California without websites”" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn primary" type="submit" disabled={!text.trim()}>
            Ask
          </button>
        </form>
        <div className="row wrap" style={{ marginTop: 10 }}>
          {QUICK.map((q) => (
            <button key={q} className="btn sm ghost" onClick={() => ask(q)}>
              {q}
            </button>
          ))}
        </div>
      </div>

      {data.missedExecutions.map((m) => (
        <div key={m.id} className="banner row" style={{ justifyContent: 'space-between' }}>
          <span>
            Missed scheduled run: <b>{m.name}</b> at {fmtDateTime(m.scheduled_for)} — the backend wasn’t running.
          </span>
          <button className="btn sm" onClick={() => retry(m.id)}>
            Retry now
          </button>
        </div>
      ))}

      <div className="grid-4">
        <Card onClick={() => go('lead-generation')}>
          <Stat n={`${s.qualifiedToday}/${data.target}`} label="Qualified leads today" />
          <div style={{ marginTop: 10 }}>
            <Progress value={s.qualifiedToday / data.target} />
          </div>
        </Card>
        <Card onClick={() => go('leads')}>
          <Stat n={s.totals.qualified} label="Qualified leads in CRM" hint="No official website found during research" />
        </Card>
        <Card onClick={() => go('agents')}>
          <Stat n={data.activeTasks.length} label="Active agent tasks" />
        </Card>
        <Card onClick={() => go('settings')}>
          <Stat n={data.pendingApprovals} label="Pending approvals" hint="External actions always need your approval" />
        </Card>
      </div>

      <div className="grid-3">
        <Card title="Today’s qualified leads" action={<button className="btn sm" onClick={() => go('leads')}>Lead database</button>}>
          {data.todaysLeads.length ? (
            data.todaysLeads.slice(0, 8).map((l) => (
              <div key={l.id} className="list-row">
                <div className="grow">
                  <div>{l.name}</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>
                    {l.industry} · {l.city}, {l.state}
                  </div>
                </div>
                <Chip tone="green">{l.score}</Chip>
              </div>
            ))
          ) : (
            <Empty title="None yet today">The 9:00 AM run or a manual run fills this list.</Empty>
          )}
        </Card>
        <Card title="Agents" action={<button className="btn sm" onClick={() => go('agents')}>All agents</button>}>
          {data.activeTasks.length ? (
            data.activeTasks.map((t) => (
              <div key={t.id} className="stack" style={{ gap: 6, marginBottom: 10 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span>{t.title}</span>
                  <Chip tone="blue" dot>
                    {t.status}
                  </Chip>
                </div>
                <Progress value={t.progress} />
                <span className="faint" style={{ fontSize: 11 }}>
                  {t.progress_label ?? 'Starting…'}
                </span>
              </div>
            ))
          ) : data.recentTasks.length ? (
            data.recentTasks.slice(0, 5).map((t) => (
              <div key={t.id} className="list-row">
                <span className="grow">{t.title}</span>
                <Chip tone={STATE_TONE[t.status]} dot>
                  {t.status}
                </Chip>
              </div>
            ))
          ) : (
            <Empty title="No agent activity yet" />
          )}
        </Card>
        <Card title="Schedule">
          {data.automations.map((a) => (
            <div key={a.id} className="stack" style={{ gap: 4 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span>{a.name}</span>
                <Chip tone={a.enabled ? 'green' : undefined} dot>
                  {a.enabled ? 'enabled' : 'paused'}
                </Chip>
              </div>
              <span className="muted" style={{ fontSize: 12 }}>
                Next: {a.nextRun ? fmtDateTime(a.nextRun) : '—'}
              </span>
              <span className="faint" style={{ fontSize: 12 }}>
                Last: {a.lastExecution ? `${a.lastExecution.status} · ${fmtDateTime(a.lastExecution.created_at)}` : 'never run'}
              </span>
            </div>
          ))}
          <div className="section-title" style={{ marginTop: 14 }}>
            Follow-ups
          </div>
          {data.followUps.length ? (
            data.followUps.map((f) => (
              <div key={f.id} className="list-row">
                <span className="grow">{f.name}</span>
                <span className="faint">{fmtDate(f.due_date)}</span>
              </div>
            ))
          ) : (
            <span className="faint">No open follow-ups.</span>
          )}
        </Card>
      </div>

      <div className="grid-2">
        <Card title="CRM overview">
          {s.byStage.length ? (
            <div className="row wrap">
              {s.byStage.map((b) => (
                <Chip key={b.stage}>
                  {b.stage}: <b style={{ color: 'var(--text)' }}>{b.n}</b>
                </Chip>
              ))}
            </div>
          ) : (
            <Empty title="CRM is empty" />
          )}
          <div className="grid-3" style={{ marginTop: 14 }}>
            <Stat n={s.totals.excludedWebsite} label="Excluded (website found)" />
            <Stat n={s.totals.uncertain} label="Uncertain" />
            <Stat n={s.totals.duplicates} label="Duplicates removed" />
          </div>
        </Card>
        <Card title="System connections" action={<button className="btn sm" onClick={() => go('settings')}>Settings</button>}>
          <div className="row wrap">
            {data.integrations.map((i) => (
              <Chip key={i.key} tone={STATE_TONE[i.state]} dot>
                {i.name.replace(/ \(.*\)$/, '')}: {i.state === 'not_built' ? `phase ${i.phase}` : label(i.state)}
              </Chip>
            ))}
          </div>
        </Card>
      </div>

      <Card title="Notifications & activity">
        {data.activity.length ? (
          data.activity.slice(0, 10).map((a) => (
            <div key={a.id} className="list-row" style={{ fontSize: 12 }}>
              <span className="faint" style={{ width: 120 }}>
                {fmtDateTime(a.at)}
              </span>
              <span className="grow">
                {a.action.replace(/[._]/g, ' ')} {a.target ? <span className="faint">· {a.target}</span> : null}
              </span>
              <span className="faint">{a.actor}</span>
              {a.outcome !== 'ok' && <Chip tone="red">{a.outcome}</Chip>}
            </div>
          ))
        ) : (
          <Empty title="No activity yet" />
        )}
      </Card>
    </div>
  );
}
