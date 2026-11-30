import { useState } from 'react';
import { api, fmtDateTime } from '../api';
import { TaskDrawer } from '../pages/Agents';
import { Chip, Progress, STATE_TONE, Spinner, usePoll } from './ui';

export type ActiveTask = { id: string; title: string; progress: number; progress_label: string | null; agent_id: string; status: string };
export type RecentTask = { id: string; title: string; status: string; finished_at: string | null; created_at: string };
type Log = { id: number; at: string; level: string; message: string };
type Detail = ActiveTask & { error: string | null; result_json: string | null; logs: Log[] };
type Agent = { id: string; name: string };

/** Everything shown here is read from the task's own log: nothing is invented to look busy. */
export function summarizeLogs(logs: Log[]) {
  const searches = logs.filter((l) => l.message.startsWith('search:')).length;
  const pages = logs.filter((l) => l.message.startsWith('open:')).length;
  const steps = logs.filter((l) => l.level === 'step');
  const errors = logs.filter((l) => l.level === 'error');
  const verifying = logs.some((l) => /Verifying independently/.test(l.message));
  const saved = logs.filter((l) => /^✓ QUALIFIED/.test(l.message)).length;
  const batch = [...steps].reverse().map((l) => /^Batch (\d+)\/(\d+)/.exec(l.message)).find(Boolean);
  const lastTool = [...logs].reverse().find((l) => /^(search|open):/.test(l.message));
  const nowLine = lastTool ? (lastTool.message.startsWith('search:') ? `Searching: ${lastTool.message.slice(7).trim()}` : `Reading: ${lastTool.message.slice(5).trim()}`) : null;
  return { searches, pages, steps, errors, verifying, saved, batch: batch ? { n: Number(batch[1]), of: Number(batch[2]) } : null, nowLine };
}

function TaskActivity({ task, agentName, onOpen }: { task: ActiveTask; agentName: string; onOpen: () => void }) {
  const d = usePoll(() => api.get<Detail>(`/api/tasks/${task.id}`), 2500, [task.id]);
  const s = summarizeLogs(d.data?.logs ?? []);
  const doneSteps = s.steps.slice(0, -1).slice(-4);
  const currentStep = s.steps.at(-1);
  return (
    <div className="activity-task">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="grow">
          <div className="faint" style={{ fontSize: 11 }}>{agentName}</div>
          <div style={{ fontWeight: 560 }}>{task.title}</div>
        </div>
        <Chip tone={STATE_TONE[task.status]} dot>
          {task.status}
        </Chip>
      </div>
      <Progress value={task.progress} />
      <div className="faint" style={{ fontSize: 11.5 }}>
        {task.progress_label ?? 'Starting…'}
        {s.batch ? ` · batch ${s.batch.n} of up to ${s.batch.of}` : ''}
      </div>
      {s.nowLine && (
        <div className="row muted" style={{ fontSize: 11.5 }}>
          <Spinner />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.nowLine}</span>
        </div>
      )}
      <div className="row wrap">
        {s.searches > 0 && <Chip>web search ×{s.searches}</Chip>}
        {s.pages > 0 && <Chip>pages read ×{s.pages}</Chip>}
        {s.verifying && <Chip tone="blue">independent verifier</Chip>}
        {s.saved > 0 && <Chip tone="green">{s.saved} lead{s.saved > 1 ? 's' : ''} saved</Chip>}
      </div>
      {(doneSteps.length > 0 || currentStep) && (
        <div className="steps">
          {doneSteps.map((l) => (
            <div key={l.id} className="done">
              <i>✓</i> {l.message.slice(0, 110)}
            </div>
          ))}
          {currentStep && (
            <div className="now">
              <i>●</i> {currentStep.message.slice(0, 110)}
            </div>
          )}
          {s.batch && s.batch.of > s.batch.n && (
            <div className="pending">
              <i>○</i> up to {s.batch.of - s.batch.n} more batch{s.batch.of - s.batch.n > 1 ? 'es' : ''} (stops early once the target is met)
            </div>
          )}
        </div>
      )}
      {s.errors.length > 0 && (
        <div className="banner red" style={{ fontSize: 11.5, padding: '7px 10px' }}>
          {s.errors.length} error{s.errors.length > 1 ? 's' : ''}: {s.errors.at(-1)!.message.slice(0, 140)}
        </div>
      )}
      <button className="btn sm" onClick={onOpen}>
        Full log
      </button>
    </div>
  );
}

export function AgentActivity({ active, recent, onChange }: { active: ActiveTask[]; recent: RecentTask[]; onChange?: () => void }) {
  const agents = usePoll(() => api.get<Agent[]>('/api/agents'), 60000);
  const [openId, setOpenId] = useState<string | null>(null);
  const name = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? id.replace(/-/g, ' ');
  const lastDone = recent.find((t) => !['queued', 'running'].includes(t.status));
  return (
    <div className="stack" style={{ gap: 12 }}>
      {active.length === 0 ? (
        <div className="faint" style={{ fontSize: 12.5 }}>
          No agent is running. Ask NEXUS to start one, e.g. “start today’s lead generation”.
        </div>
      ) : (
        active.map((t) => <TaskActivity key={t.id} task={t} agentName={name(t.agent_id)} onOpen={() => setOpenId(t.id)} />)
      )}
      {lastDone && (
        <div className="list-row" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <div className="faint" style={{ fontSize: 11 }}>Last finished</div>
            <div style={{ fontSize: 12.5 }}>{lastDone.title}</div>
            <div className="faint" style={{ fontSize: 11 }}>{lastDone.finished_at ? fmtDateTime(lastDone.finished_at) : ''}</div>
          </div>
          <div className="stack" style={{ gap: 4, justifyItems: 'end' }}>
            <Chip tone={STATE_TONE[lastDone.status]} dot>
              {lastDone.status}
            </Chip>
            <button className="btn sm ghost" onClick={() => setOpenId(lastDone.id)}>
              Result
            </button>
          </div>
        </div>
      )}
      <TaskDrawer id={openId} onClose={() => setOpenId(null)} onChange={onChange} />
    </div>
  );
}
