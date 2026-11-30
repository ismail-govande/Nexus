import { useEffect, useRef, useState } from 'react';
import { api, fmtDateTime, streamChat, type ChatStreamEvent } from '../api';
import { Markdown } from '../components/Markdown';
import { AgentActivity } from '../components/AgentActivity';
import { CORE_LABEL, NexusCore, type CoreState } from '../components/NexusCore';
import { useNexusStatus } from '../components/status';
import { Card, Chip, Progress, Spinner, usePoll, useToast } from '../components/ui';

type Conv = { id: string; title: string; updated_at: string };
type Msg = { id: string; role: 'user' | 'assistant' | 'system' | 'tool'; content: string; created_at: string; metadata?: { tools?: { name: string; ok: boolean; summary: string }[]; mode?: string } | null };
type Live = { tools: { name: string; ok: boolean; summary: string }[]; text: string; status: string | null };

const SUGGEST = ["Start today's lead generation", 'Show my top 5 qualified leads', "Give me today's business briefing", 'Which integrations are connected?', 'What agents do you have?'];
const STARTERS = [
  { t: 'Run lead generation', d: 'Research real businesses without an official website', q: "Start today's lead generation" },
  { t: 'Top prospects', d: 'Your five best qualified leads, with sources', q: 'Show my top 5 qualified leads' },
  { t: 'Daily briefing', d: 'Leads, tasks, approvals and follow-ups', q: "Give me today's business briefing" },
  { t: 'System check', d: 'Which integrations are connected', q: 'Which integrations are connected?' },
];

export function Assistant({ prefill, clearPrefill }: { prefill: string | null; clearPrefill: () => void }) {
  const [q, setQ] = useState('');
  const convs = usePoll(() => api.get<Conv[]>(`/api/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`), 0, [q]);
  const [active, setActive] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<Live | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const sentPrefill = useRef(false);
  const status = useNexusStatus();
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const working = (status.data?.activeTasks.length ?? 0) > 0;
  const unreachable = !!status.error && !status.data;
  const core: CoreState = unreachable ? 'offline' : errMsg ? 'error' : busy ? (live?.tools.length ? 'working' : 'thinking') : working ? 'working' : status.claude === false ? 'offline' : 'idle';
  const sub =
    core === 'offline'
      ? status.claude === false
        ? 'Claude isn’t connected. NEXUS answers from the database in offline command mode.'
        : 'The NEXUS backend isn’t reachable.'
      : core === 'error'
        ? errMsg
        : core === 'thinking'
          ? (live?.status ?? 'Composing a reply…')
          : core === 'working'
            ? busy
              ? `Using ${live!.tools.map((t) => t.name.replace(/_/g, ' ')).join(', ')}`
              : `${status.data!.activeTasks.length} agent task${status.data!.activeTasks.length > 1 ? 's' : ''} running · details on the Agents page${status.claude === false ? ' · chat is in offline command mode' : ''}`
            : 'Ready for a command. Nothing is sent, called or published without your approval.';

  const open = async (id: string | null) => {
    abort.current?.abort();
    setActive(id);
    setLive(null);
    if (!id) return setMessages([]);
    try {
      const c = await api.get<{ messages: Msg[] }>(`/api/conversations/${id}`);
      setMessages(c.messages);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [messages, live]);

  const send = async (raw: string) => {
    const t = raw.trim();
    if (!t || busy) return;
    setText('');
    setErrMsg(null);
    setBusy(true);
    const tmp: Msg = { id: `tmp-${Date.now()}`, role: 'user', content: t, created_at: new Date().toISOString() };
    setMessages((m) => [...m, tmp]);
    setLive({ tools: [], text: '', status: 'Thinking…' });
    const ctrl = new AbortController();
    abort.current = ctrl;
    let convId = active;
    let finalText = '';
    const tools: Live['tools'] = [];
    let errorText: string | null = null;
    try {
      await streamChat(
        { conversationId: active, text: t },
        (e: ChatStreamEvent) => {
          if (e.type === 'status') setLive((l) => (l ? { ...l, status: e.text ?? null } : l));
          else if (e.type === 'tool') {
            tools.push({ name: e.name!, ok: !!e.ok, summary: e.summary ?? '' });
            setLive((l) => (l ? { ...l, tools: [...tools] } : l));
          } else if (e.type === 'delta') {
            finalText += e.text ?? '';
            setLive((l) => (l ? { ...l, text: finalText, status: null } : l));
          } else if (e.type === 'done') setMode(e.mode ?? null);
          else if (e.type === 'error') errorText = e.text ?? 'Error';
          else if (e.type === 'conversation') convId = e.conversationId ?? convId;
        },
        ctrl.signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') errorText = (err as Error).message;
    }
    setBusy(false);
    setLive(null);
    if (errorText) {
      toast(errorText, 'error');
      setErrMsg(errorText);
      setTimeout(() => setErrMsg(null), 15000);
    }
    if (convId) {
      setActive(convId);
      try {
        const c = await api.get<{ messages: Msg[] }>(`/api/conversations/${convId}`);
        setMessages(c.messages);
      } catch {
        /* keep optimistic view */
      }
      convs.reload();
    }
  };

  useEffect(() => {
    if (prefill && !sentPrefill.current) {
      sentPrefill.current = true;
      clearPrefill();
      open(null).then(() => send(prefill));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill]);

  const archive = async (id: string) => {
    await api.del(`/api/conversations/${id}`);
    if (active === id) open(null);
    convs.reload();
  };

  const sd = status.data;
  return (
    <div className={`assistant ${history ? 'show-history' : ''}`}>
      <aside className="card chat-list">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2>Conversations</h2>
          <button className="btn sm" onClick={() => open(null)}>
            New
          </button>
        </div>
        <input className="input" placeholder="Search conversations" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="stack" style={{ gap: 2, overflow: 'auto' }}>
          {(convs.data ?? []).map((c) => (
            <div key={c.id} className={`conv ${active === c.id ? 'active' : ''}`}>
              <button className="grow" onClick={() => { open(c.id); setHistory(false); }}>
                <span>{c.title}</span>
                <small>{fmtDateTime(c.updated_at)}</small>
              </button>
              <button className="icon-btn" title="Archive conversation" aria-label="Archive conversation" onClick={() => archive(c.id)}>
                ×
              </button>
            </div>
          ))}
          {convs.data && !convs.data.length && <span className="faint" style={{ padding: 8 }}>{q ? 'No matches.' : 'No conversations yet.'}</span>}
        </div>
      </aside>

      <section className="card chat-main">
        <header className="assistant-head">
          <NexusCore state={core} size={54} />
          <div className="grow">
            <div className="row">
              <h2 style={{ letterSpacing: '0.12em' }}>NEXUS</h2>
              <span className={`state-pill ${core}`} role="status">
                {CORE_LABEL[core]}
              </span>
            </div>
            <div className="muted status-sub" title={sub ?? ''}>
              {sub}
            </div>
          </div>
          <button className="btn sm ghost history-toggle" onClick={() => setHistory((h) => !h)}>
            History
          </button>
          <button className="btn sm" disabled title="Voice input is planned for Phase 5. It is not available yet.">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
            Voice · Phase 5
          </button>
        </header>

        <div className="chat-scroll" ref={scroller}>
          {!messages.length && !live ? (
            <div className="stack" style={{ gap: 16, paddingTop: 6 }}>
              <div>
                <h1 style={{ fontSize: 22 }}>What should NEXUS do?</h1>
                <p className="muted" style={{ marginTop: 6, maxWidth: 560 }}>
                  Start lead generation, look up leads, check on agents or record a business decision. NEXUS can never send, call or publish without your approval.
                </p>
              </div>
              <div className="starters">
                {STARTERS.map((st) => (
                  <button key={st.t} className="starter" onClick={() => send(st.q)}>
                    <b>{st.t}</b>
                    <span>{st.d}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                {m.role === 'assistant' && m.metadata?.tools?.length ? (
                  <div className="row wrap" style={{ marginBottom: 6 }}>
                    {m.metadata.tools.map((t, i) => (
                      <Chip key={i} tone={t.ok ? 'green' : 'red'} dot>
                        {t.name.replace(/_/g, ' ')}
                      </Chip>
                    ))}
                  </div>
                ) : null}
                {m.role === 'assistant' ? <Markdown text={m.content} /> : <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>}
              </div>
            ))
          )}
          {live && (
            <div className="msg assistant">
              {live.tools.length > 0 && (
                <div className="row wrap" style={{ marginBottom: 6 }}>
                  {live.tools.map((t, i) => (
                    <Chip key={i} tone={t.ok ? 'green' : 'red'} dot>
                      {t.name.replace(/_/g, ' ')}
                    </Chip>
                  ))}
                </div>
              )}
              {live.text ? <Markdown text={live.text} /> : null}
              {live.status && (
                <div className="row muted">
                  <Spinner /> {live.status}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="quick-row" aria-label="Quick commands">
          {SUGGEST.map((s2) => (
            <button key={s2} className="btn sm ghost" disabled={busy} onClick={() => send(s2)}>
              {s2}
            </button>
          ))}
        </div>
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <textarea
            className="input"
            rows={2}
            placeholder="Message NEXUS…  (Enter to send, Shift+Enter for a new line)"
            aria-label="Message NEXUS"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(text);
              }
            }}
          />
          {busy ? (
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <button className="btn primary" type="submit" disabled={!text.trim()}>
              Send
            </button>
          )}
        </form>
      </section>

      <aside className="rail">
        <Card title="Agent activity">
          {sd ? <AgentActivity active={sd.activeTasks} recent={sd.recentTasks} onChange={status.reload} /> : <span className="faint">{status.error ? 'Status unavailable.' : 'Loading…'}</span>}
        </Card>
        <Card title="Pending approvals">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="stat">
              <span className="n">{sd?.pendingApprovals ?? '–'}</span>
              <span className="l">awaiting your decision</span>
            </div>
            <a className="btn sm" href="#/settings">
              Review
            </a>
          </div>
        </Card>
        <Card title="Today">
          {sd ? (
            <div className="stack" style={{ gap: 10 }}>
              <div>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="muted">Qualified today</span>
                  <b>
                    {sd.stats.qualifiedToday}/{sd.target}
                  </b>
                </div>
                <div style={{ marginTop: 6 }}>
                  <Progress value={sd.stats.qualifiedToday / sd.target} />
                </div>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">Researched today</span>
                <b>{sd.stats.researchedToday}</b>
              </div>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="muted">Qualified in CRM</span>
                <b>{sd.stats.totals.qualified ?? 0}</b>
              </div>
            </div>
          ) : (
            <span className="faint">Loading…</span>
          )}
        </Card>
      </aside>
    </div>
  );
}
