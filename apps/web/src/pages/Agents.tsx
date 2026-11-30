import { useState } from 'react';
import { api, fmtDateTime } from '../api';
import { Card, Chip, Drawer, Empty, ErrorBox, Loading, Progress, STATE_TONE, usePoll, useToast } from '../components/ui';

type Agent = { id: string; name: string; role: string; phase: number; built: boolean; allowed: string[]; tasks: Record<string, number> };
type Task = { id: string; agent_id: string; kind: string; title: string; status: string; progress: number; progress_label: string | null; error: string | null; created_by: string; created_at: string; started_at: string | null; finished_at: string | null; result_json: string | null };
type TaskDetail = Task & { logs: { id: number; at: string; level: string; message: string }[] };

export function Agents() {
  const agents = usePoll(() => api.get<Agent[]>('/api/agents'), 10000);
  const tasks = usePoll(() => api.get<Task[]>('/api/tasks?limit=60'), 3000);
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Agent roster</span>
          <h1 style={{ marginTop: 8 }}>Agents</h1>
          <p>Each agent has a fixed permission set. Agents can read, research and write to the CRM; none of them can call, email, message or publish — those always need your explicit approval.</p>
        </div>
      </div>
      {agents.error && <ErrorBox error={agents.error} retry={agents.reload} />}
      {!agents.data ? (
        <Loading />
      ) : (
        <div className="grid-3">
          {agents.data.map((a) => (
            <Card key={a.id}>
              <div className="agent-card">
                <div className="meta">
                  <h3>{a.name}</h3>
                  {a.built ? (
                    <Chip tone={a.tasks.running ? 'blue' : 'green'} dot>
                      {a.tasks.running ? 'working' : 'ready'}
                    </Chip>
                  ) : (
                    <Chip>phase {a.phase}</Chip>
                  )}
                </div>
                <p className="muted" style={{ fontSize: 12.5 }}>
                  {a.role}
                </p>
                <div className="row wrap">
                  {a.allowed.map((p) => (
                    <span key={p} className="chip" style={{ fontSize: 10.5 }}>
                      {p}
                    </span>
                  ))}
                </div>
                {a.built && (
                  <span className="faint" style={{ fontSize: 11.5 }}>
                    Tasks: {a.tasks.succeeded ?? 0} succeeded · {a.tasks.failed ?? 0} failed · {a.tasks.cancelled ?? 0} cancelled
                  </span>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card title="Task history" action={<span className="faint">Refreshes every 3 s</span>}>
        {tasks.error && <ErrorBox error={tasks.error} retry={tasks.reload} />}
        {!tasks.data ? (
          <Loading />
        ) : !tasks.data.length ? (
          <Empty title="No agent tasks yet">Start lead generation from Daily Lead Generation or ask NEXUS.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Agent</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Started by</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {tasks.data.map((t) => (
                  <tr key={t.id} className="link" onClick={() => setOpenId(t.id)}>
                    <td>{t.title}</td>
                    <td className="muted">{t.agent_id}</td>
                    <td>
                      <Chip tone={STATE_TONE[t.status]} dot>
                        {t.status}
                      </Chip>
                    </td>
                    <td style={{ minWidth: 160 }}>
                      <Progress value={t.progress} />
                      <span className="faint" style={{ fontSize: 11 }}>
                        {t.progress_label ?? ''}
                      </span>
                    </td>
                    <td className="faint">{t.created_by.replace(/^user:.*/, 'you').replace(/^cli:\d+$/, 'cli')}</td>
                    <td className="faint">{fmtDateTime(t.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <TaskDrawer id={openId} onClose={() => setOpenId(null)} onChange={tasks.reload} />
    </div>
  );
}

export function TaskDrawer({ id, onClose, onChange }: { id: string | null; onClose: () => void; onChange?: () => void }) {
  const t = usePoll(() => (id ? api.get<TaskDetail>(`/api/tasks/${id}`) : Promise.resolve(null)), id ? 2000 : 0, [id]);
  const toast = useToast();
  const cancel = async () => {
    if (!id) return;
    try {
      const r = await api.post<{ ok: boolean }>(`/api/tasks/${id}/cancel`);
      toast(r.ok ? 'Cancel requested' : 'Task is not running', r.ok ? 'ok' : '');
      t.reload();
      onChange?.();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const d = t.data;
  return (
    <Drawer open={!!id} onClose={onClose}>
      <div className="drawer-head">
        <div>
          <span className="eyebrow">Agent task</span>
          <h2 style={{ marginTop: 6 }}>{d?.title ?? 'Loading…'}</h2>
        </div>
        <div className="row">
          {d && ['queued', 'running'].includes(d.status) && (
            <button className="btn danger sm" onClick={cancel}>
              Cancel task
            </button>
          )}
          <button className="btn sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="drawer-body">
        {!d ? (
          <Loading />
        ) : (
          <>
            <dl className="kv">
              <dt>Status</dt>
              <dd>
                <Chip tone={STATE_TONE[d.status]} dot>
                  {d.status}
                </Chip>
              </dd>
              <dt>Agent</dt>
              <dd>{d.agent_id}</dd>
              <dt>Kind</dt>
              <dd>{d.kind}</dd>
              <dt>Started</dt>
              <dd>{fmtDateTime(d.started_at)}</dd>
              <dt>Finished</dt>
              <dd>{fmtDateTime(d.finished_at)}</dd>
              {d.error && (
                <>
                  <dt>Error</dt>
                  <dd style={{ color: '#ff8a93' }}>{d.error}</dd>
                </>
              )}
            </dl>
            <Progress value={d.progress} />
            <div className="section-title">Live log</div>
            <div className="log">
              {d.logs.length
                ? d.logs.map((l) => (
                    <div key={l.id} className={l.level}>
                      {new Date(l.at).toLocaleTimeString()} {l.level === 'step' ? '▸' : l.level === 'warn' ? '!' : l.level === 'error' ? '✕' : '·'} {l.message}
                    </div>
                  ))
                : 'No log lines yet.'}
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
