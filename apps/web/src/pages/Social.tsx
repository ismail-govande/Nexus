import { useState } from 'react';
import { api, fmtDate, fmtDateTime } from '../api';
import { Card, Chip, Drawer, Empty, ErrorBox, Loading, usePoll, useToast } from '../components/ui';

/**
 * The Creator Loom's own Instagram workflow. The owner creates, checks, approves and assigns; the Social Media Manager
 * sees only what is assigned to her, downloads it, publishes it by hand on Instagram and records the post link.
 * NEXUS never publishes anything itself. Every action is checked again by the database.
 */
type Item = {
  id: string; title: string; topic: string | null; format: string; status: string; hook: string | null; script: string | null; caption: string | null;
  hashtags: string[]; publishing_instructions: string | null; qc_status: string; rejection_reason: string | null; approved_at: string | null;
  scheduled_for: string | null; published_at: string | null; instagram_post_url: string | null; created_at: string;
};
type Assignment = { id: string; content_item_id?: string; assignee_id: string; status: string; due_at: string | null; notes: string | null; completed_at: string | null };
type Asset = { id: string; kind: string; storage_path: string; mime_type: string | null; size_bytes: number | null; qc_status: string };
type Detail = { item: Item; assets: Asset[]; assignments: Assignment[]; history: { id: number; from_status: string | null; to_status: string; actor_type: string; at: string }[]; published: { id: string; instagram_post_url: string; published_at: string; notes: string | null }[]; review: { owner_notes: string | null } | null };

export const STATUS: Record<string, { label: string; tone?: 'green' | 'red' | 'amber' | 'blue' }> = {
  idea: { label: 'Idea' },
  in_production: { label: 'In production', tone: 'blue' },
  awaiting_qc: { label: 'Awaiting quality check', tone: 'amber' },
  awaiting_owner_approval: { label: 'Awaiting your approval', tone: 'amber' },
  approved: { label: 'Approved', tone: 'green' },
  assigned: { label: 'Assigned', tone: 'blue' },
  ready_to_publish: { label: 'Ready to publish', tone: 'blue' },
  published: { label: 'Published', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'red' },
  archived: { label: 'Archived' },
};
const StatusChip = ({ s }: { s: string }) => (
  <Chip tone={STATUS[s]?.tone} dot>
    {STATUS[s]?.label ?? s}
  </Chip>
);

// Owner moves that the database allows (it refuses anything else)
const OWNER_NEXT: Record<string, { to: string; label: string; primary?: boolean }[]> = {
  idea: [{ to: 'in_production', label: 'Start production', primary: true }],
  in_production: [{ to: 'awaiting_qc', label: 'Send to quality check', primary: true }],
  awaiting_qc: [
    { to: 'awaiting_owner_approval', label: 'Send for approval', primary: true },
    { to: 'in_production', label: 'Back to production' },
  ],
  awaiting_owner_approval: [{ to: 'approved', label: 'Approve', primary: true }],
  rejected: [{ to: 'in_production', label: 'Revise' }],
};

const copy = async (text: string, toast: ReturnType<typeof useToast>, what: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`, 'ok');
  } catch {
    toast('Copy failed: select the text and copy it manually', 'error');
  }
};

export function ContentDrawer({ id, owner, onClose, onChange }: { id: string | null; owner: boolean; onClose: () => void; onChange?: () => void }) {
  const d = usePoll(() => (id ? api.get<Detail>(`/api/social/items/${id}`) : Promise.resolve(null)), 0, [id]);
  const assignees = usePoll(() => (owner && id ? api.get<{ id: string; email: string; display_name: string | null }[]>('/api/social/assignees') : Promise.resolve([])), 0, [owner, id]);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [postUrl, setPostUrl] = useState('');
  const [pubNotes, setPubNotes] = useState('');
  const [assignee, setAssignee] = useState('');
  const [kind, setKind] = useState('video');
  const [notes, setNotes] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, 'ok');
      d.reload();
      onChange?.();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const fileUrl = async (assetId: string, download: boolean) => (await api.get<{ url: string }>(`/api/social/assets/${assetId}/url${download ? '?download=1' : ''}`)).url;

  const data = d.data;
  const it = data?.item;
  const myAssignment = data?.assignments.find((a) => ['assigned', 'accepted', 'completed'].includes(a.status));

  return (
    <Drawer open={!!id} onClose={() => { setPreview(null); onClose(); }}>
      <div className="drawer-head">
        <div>
          <span className="eyebrow">{owner ? 'Content item' : 'Assigned to you'}</span>
          <h2 style={{ marginTop: 6 }}>{it?.title ?? 'Loading…'}</h2>
          {it && (
            <div className="row wrap" style={{ marginTop: 8 }}>
              <StatusChip s={it.status} />
              <Chip tone={it.qc_status === 'passed' ? 'green' : it.qc_status === 'failed' ? 'red' : undefined}>QC {it.qc_status}</Chip>
              {it.scheduled_for && <Chip>Planned {fmtDate(it.scheduled_for)}</Chip>}
            </div>
          )}
        </div>
        <button className="btn sm" onClick={() => { setPreview(null); onClose(); }}>
          Close
        </button>
      </div>
      <div className="drawer-body">
        {d.error && <ErrorBox error={d.error} retry={d.reload} />}
        {!data ? (
          !d.error && <Loading />
        ) : (
          <>
            {/* ---- Actions ---- */}
            {owner ? (
              <Card title="Next step">
                <div className="row wrap">
                  {(OWNER_NEXT[it!.status] ?? []).map((n) => (
                    <button key={n.to} className={`btn sm ${n.primary ? 'primary' : ''}`} disabled={busy || (n.to === 'approved' && it!.qc_status !== 'passed')} title={n.to === 'approved' && it!.qc_status !== 'passed' ? 'Pass the quality check first' : undefined} onClick={() => run(() => api.post(`/api/social/items/${it!.id}/status`, { status: n.to }), `Moved to ${STATUS[n.to].label}`)}>
                      {n.label}
                    </button>
                  ))}
                  {it!.status === 'awaiting_owner_approval' && (
                    <button className="btn sm danger" disabled={busy} onClick={() => { const reason = window.prompt('Why is this rejected? (shown in the history)'); if (reason) run(() => api.post(`/api/social/items/${it!.id}/status`, { status: 'rejected', reason }), 'Rejected'); }}>
                      Reject
                    </button>
                  )}
                  {['awaiting_qc', 'awaiting_owner_approval'].includes(it!.status) && (
                    <>
                      <button className="btn sm" disabled={busy || it!.qc_status === 'passed'} onClick={() => run(() => api.post(`/api/social/items/${it!.id}/qc`, { qcStatus: 'passed' }), 'Quality check passed')}>
                        Mark QC passed
                      </button>
                      <button className="btn sm" disabled={busy || it!.qc_status === 'failed'} onClick={() => run(() => api.post(`/api/social/items/${it!.id}/qc`, { qcStatus: 'failed' }), 'Quality check failed')}>
                        Mark QC failed
                      </button>
                    </>
                  )}
                  {it!.status !== 'archived' && (
                    <button className="btn sm ghost" disabled={busy} onClick={() => window.confirm('Archive this item?') && run(() => api.post(`/api/social/items/${it!.id}/status`, { status: 'archived' }), 'Archived')}>
                      Archive
                    </button>
                  )}
                </div>
                {it!.status === 'approved' && (
                  <div className="row wrap" style={{ marginTop: 12 }}>
                    <select className="input" style={{ maxWidth: 280 }} value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                      <option value="">Assign to…</option>
                      {(assignees.data ?? []).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.display_name || a.email}
                        </option>
                      ))}
                    </select>
                    <button className="btn sm primary" disabled={busy || !assignee} onClick={() => run(() => api.post(`/api/social/items/${it!.id}/assign`, { assigneeId: assignee }), 'Assigned')}>
                      Assign for publishing
                    </button>
                    {assignees.data && !assignees.data.length && <span className="faint" style={{ fontSize: 12 }}>No active Social Media Manager yet. Invite one in Team & Access.</span>}
                  </div>
                )}
                {it!.status === 'rejected' && it!.rejection_reason && <p className="faint" style={{ marginTop: 8 }}>Rejected: {it!.rejection_reason}</p>}
              </Card>
            ) : (
              <Card title="Publishing">
                {it!.status === 'published' ? (
                  <p className="muted">
                    Published {it!.published_at ? fmtDateTime(it!.published_at) : ''} ·{' '}
                    <a href={it!.instagram_post_url ?? '#'} target="_blank" rel="noreferrer">
                      View on Instagram
                    </a>
                  </p>
                ) : (
                  <div className="stack" style={{ gap: 10 }}>
                    {it!.status === 'assigned' && (
                      <button className="btn sm" disabled={busy} onClick={() => run(() => api.post(`/api/social/items/${it!.id}/progress`, { status: 'ready_to_publish' }), 'Marked ready to publish')}>
                        Mark ready to publish
                      </button>
                    )}
                    <label className="field">
                      Instagram post link (after you publish it on Instagram)
                      <input className="input" placeholder="https://www.instagram.com/reel/…" value={postUrl} onChange={(e) => setPostUrl(e.target.value)} />
                    </label>
                    <label className="field">
                      Publishing notes (optional)
                      <input className="input" value={pubNotes} onChange={(e) => setPubNotes(e.target.value)} />
                    </label>
                    <button className="btn primary" disabled={busy || !postUrl.trim()} onClick={() => run(() => api.post(`/api/social/items/${it!.id}/progress`, { status: 'published', instagramPostUrl: postUrl.trim(), notes: pubNotes || undefined }), 'Marked as published')}>
                      Mark as published
                    </button>
                    <p className="faint" style={{ fontSize: 11.5 }}>NEXUS never posts for you. Publish on Instagram yourself, then paste the post link here.</p>
                  </div>
                )}
              </Card>
            )}

            {/* ---- Files ---- */}
            <Card title="Files">
              {data.assets.length === 0 && <span className="faint">{owner ? 'No files yet.' : 'No files available yet.'}</span>}
              {data.assets.map((a) => (
                <div key={a.id} className="list-row">
                  <div className="grow">
                    <div>{a.storage_path.split('/').pop()}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>
                      {a.kind} · {a.size_bytes ? `${(a.size_bytes / 1048576).toFixed(1)} MB` : ''} {owner && <>· QC {a.qc_status}</>}
                    </div>
                  </div>
                  <div className="row">
                    {a.kind === 'video' && (
                      <button className="btn sm" onClick={async () => { try { setPreview(await fileUrl(a.id, false)); } catch (e) { toast((e as Error).message, 'error'); } }}>
                        Preview
                      </button>
                    )}
                    <button className="btn sm" onClick={async () => { try { window.location.href = await fileUrl(a.id, true); } catch (e) { toast((e as Error).message, 'error'); } }}>
                      Download
                    </button>
                    {owner && a.qc_status !== 'passed' && (
                      <button className="btn sm ghost" onClick={() => run(() => api.patch(`/api/social/assets/${a.id}`, { qcStatus: 'passed' }), 'File passed QC')}>
                        Pass QC
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {preview && <video src={preview} controls playsInline style={{ width: '100%', maxHeight: 520, marginTop: 12, borderRadius: 12, background: '#000' }} />}
              {owner && (
                <div className="row wrap" style={{ marginTop: 12 }}>
                  <select className="input" style={{ maxWidth: 160 }} value={kind} onChange={(e) => setKind(e.target.value)}>
                    {['video', 'thumbnail', 'voiceover', 'captions', 'script'].map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                  <label className="btn sm">
                    Upload file
                    <input type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(() => api.upload(`/api/social/items/${it!.id}/assets`, f, { 'X-Asset-Kind': kind }), 'Uploaded to private storage'); }} />
                  </label>
                  <span className="faint" style={{ fontSize: 11.5 }}>Stored privately. The employee only sees files that passed QC on items assigned to her.</span>
                </div>
              )}
            </Card>

            {/* ---- Copy-ready text ---- */}
            <Card title="Caption and hashtags">
              <div className="stack" style={{ gap: 10 }}>
                <div className="log" style={{ maxHeight: 220 }}>{it!.caption || 'No caption yet.'}</div>
                <div className="row wrap">
                  <button className="btn sm" disabled={!it!.caption} onClick={() => copy(it!.caption ?? '', toast, 'Caption')}>
                    Copy caption
                  </button>
                  <button className="btn sm" disabled={!it!.hashtags.length} onClick={() => copy(it!.hashtags.join(' '), toast, 'Hashtags')}>
                    Copy hashtags
                  </button>
                  <span className="faint" style={{ fontSize: 12 }}>{it!.hashtags.join(' ')}</span>
                </div>
                {it!.publishing_instructions && (
                  <>
                    <div className="section-title">Publishing instructions</div>
                    <div className="log" style={{ maxHeight: 200 }}>{it!.publishing_instructions}</div>
                  </>
                )}
              </div>
            </Card>

            {myAssignment && (
              <Card title={owner ? 'Assignment' : 'Your task'}>
                <div className="row wrap" style={{ justifyContent: 'space-between' }}>
                  <span>
                    Status: <b>{myAssignment.status}</b>
                    {myAssignment.due_at ? ` · due ${fmtDateTime(myAssignment.due_at)}` : ''}
                  </span>
                  {!owner && (
                    <div className="row">
                      {myAssignment.status === 'assigned' && (
                        <button className="btn sm" disabled={busy} onClick={() => run(() => api.patch(`/api/social/assignments/${myAssignment.id}`, { status: 'accepted' }), 'Accepted')}>
                          Accept
                        </button>
                      )}
                      {myAssignment.status !== 'completed' && (
                        <button className="btn sm primary" disabled={busy} onClick={() => run(() => api.patch(`/api/social/assignments/${myAssignment.id}`, { status: 'completed' }), 'Task completed')}>
                          Complete task
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {!owner && myAssignment.status !== 'completed' && (
                  <div className="row" style={{ marginTop: 10 }}>
                    <input className="input" placeholder="Notes for the owner" value={notes ?? myAssignment.notes ?? ''} onChange={(e) => setNotes(e.target.value)} />
                    <button className="btn sm" disabled={busy || notes === null} onClick={() => run(() => api.patch(`/api/social/assignments/${myAssignment.id}`, { notes: notes ?? '' }), 'Notes saved')}>
                      Save
                    </button>
                  </div>
                )}
                {owner && myAssignment.notes && <p className="muted" style={{ marginTop: 8 }}>Notes: {myAssignment.notes}</p>}
              </Card>
            )}

            {(it!.hook || it!.script || it!.topic) && (
              <Card title="Script">
                {it!.topic && <p className="muted">Topic: {it!.topic}</p>}
                {it!.hook && <p style={{ marginTop: 6 }}>Hook: {it!.hook}</p>}
                {it!.script && <div className="log" style={{ marginTop: 8 }}>{it!.script}</div>}
              </Card>
            )}

            {data.published.length > 0 && (
              <Card title="Published">
                {data.published.map((p) => (
                  <div key={p.id} className="list-row">
                    <a href={p.instagram_post_url} target="_blank" rel="noreferrer">
                      {p.instagram_post_url}
                    </a>
                    <span className="faint">{fmtDateTime(p.published_at)}</span>
                  </div>
                ))}
              </Card>
            )}

            <Card title="History">
              {data.history.map((h) => (
                <div key={h.id} className="list-row">
                  <span>
                    {h.from_status ? `${STATUS[h.from_status]?.label ?? h.from_status} → ` : ''}
                    <b>{STATUS[h.to_status]?.label ?? h.to_status}</b>
                  </span>
                  <span className="faint">
                    {h.actor_type === 'agent' ? 'NEXUS' : 'person'} · {fmtDateTime(h.at)}
                  </span>
                </div>
              ))}
            </Card>
          </>
        )}
      </div>
    </Drawer>
  );
}

const TABS: { key: string; label: string; statuses: string[] }[] = [
  { key: 'review', label: 'Needs you', statuses: ['awaiting_qc', 'awaiting_owner_approval', 'approved'] },
  { key: 'pipeline', label: 'In progress', statuses: ['idea', 'in_production'] },
  { key: 'publishing', label: 'With the team', statuses: ['assigned', 'ready_to_publish'] },
  { key: 'published', label: 'Published', statuses: ['published'] },
  { key: 'other', label: 'Rejected / archived', statuses: ['rejected', 'archived'] },
];

/** Owner: the whole content pipeline. */
export function SocialContent() {
  const list = usePoll(() => api.get<{ items: Item[]; assignments: Assignment[] }>('/api/social/items'), 15000);
  const [tab, setTab] = useState('review');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const [form, setForm] = useState({ title: '', topic: '', hook: '', caption: '', hashtags: '', publishing_instructions: '', scheduled_for: '' });

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body = { ...form, hashtags: form.hashtags.split(/[\s,]+/).filter(Boolean), scheduled_for: form.scheduled_for || null };
      const it = await api.post<Item>('/api/social/items', body);
      toast('Content item created', 'ok');
      setCreating(false);
      setForm({ title: '', topic: '', hook: '', caption: '', hashtags: '', publishing_instructions: '', scheduled_for: '' });
      list.reload();
      setOpen(it.id);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  if (list.error && !list.data) return <ErrorBox error={list.error} retry={list.reload} />;
  const items = list.data?.items ?? [];
  const shown = items.filter((i) => TABS.find((t) => t.key === tab)!.statuses.includes(i.status));
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Social media · The Creator Loom</span>
          <h1 style={{ marginTop: 8 }}>Content</h1>
          <p>Quality check, approve and assign The Creator Loom's own Reels. Your Social Media Manager publishes them by hand and records the link. NEXUS never posts automatically.</p>
        </div>
        <button className="btn primary" onClick={() => setCreating((c) => !c)}>
          {creating ? 'Cancel' : 'New content item'}
        </button>
      </div>
      {creating && (
        <Card title="New content item">
          <form className="stack" onSubmit={create}>
            <div className="grid-2">
              <label className="field">
                Title
                <input className="input" required minLength={2} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </label>
              <label className="field">
                Planned date
                <input className="input" type="date" value={form.scheduled_for} onChange={(e) => setForm({ ...form, scheduled_for: e.target.value })} />
              </label>
              <label className="field">
                Topic
                <input className="input" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />
              </label>
              <label className="field">
                Hook
                <input className="input" value={form.hook} onChange={(e) => setForm({ ...form, hook: e.target.value })} />
              </label>
            </div>
            <label className="field">
              Caption
              <textarea className="input" value={form.caption} onChange={(e) => setForm({ ...form, caption: e.target.value })} />
            </label>
            <label className="field">
              Hashtags (space separated)
              <input className="input" value={form.hashtags} onChange={(e) => setForm({ ...form, hashtags: e.target.value })} />
            </label>
            <label className="field">
              Publishing instructions for the Social Media Manager
              <textarea className="input" value={form.publishing_instructions} onChange={(e) => setForm({ ...form, publishing_instructions: e.target.value })} />
            </label>
            <button className="btn primary" type="submit">
              Create
            </button>
          </form>
        </Card>
      )}
      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
            {t.label} ({items.filter((i) => t.statuses.includes(i.status)).length})
          </button>
        ))}
      </div>
      {!list.data ? (
        <Loading />
      ) : shown.length === 0 ? (
        <Empty title="Nothing here">{tab === 'review' ? 'No content is waiting for a check, an approval or an assignment.' : 'No content in this stage.'}</Empty>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Status</th>
                  <th>QC</th>
                  <th>Planned</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.id} className="link" onClick={() => setOpen(i.id)}>
                    <td>{i.title}</td>
                    <td>
                      <StatusChip s={i.status} />
                    </td>
                    <td>{i.qc_status}</td>
                    <td>{i.scheduled_for ? fmtDate(i.scheduled_for) : '—'}</td>
                    <td className="faint">{fmtDate(i.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <ContentDrawer id={open} owner onClose={() => setOpen(null)} onChange={list.reload} />
    </div>
  );
}

/** Social Media Manager: only what is assigned to her (the database enforces this). */
export function Workspace({ name }: { name: string }) {
  const list = usePoll(() => api.get<{ items: Item[]; assignments: Assignment[] }>('/api/social/items'), 20000);
  const [open, setOpen] = useState<string | null>(null);
  if (list.error && !list.data) return <ErrorBox error={list.error} retry={list.reload} />;
  const items = list.data?.items ?? [];
  const todo = items.filter((i) => ['assigned', 'ready_to_publish'].includes(i.status));
  const done = items.filter((i) => i.status === 'published');
  const byDate = [...todo].sort((a, b) => (a.scheduled_for ?? '9999').localeCompare(b.scheduled_for ?? '9999'));
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Social media workspace</span>
          <h1 style={{ marginTop: 8 }}>Hi {name}</h1>
          <p>Your approved Reels to publish on The Creator Loom's Instagram. Download the file, copy the caption and hashtags, publish on Instagram, then paste the post link here.</p>
        </div>
      </div>
      <div className="grid-3">
        <Card>
          <div className="stat">
            <span className="n">{todo.filter((i) => i.status === 'assigned').length}</span>
            <span className="l">assigned to you</span>
          </div>
        </Card>
        <Card>
          <div className="stat">
            <span className="n">{todo.filter((i) => i.status === 'ready_to_publish').length}</span>
            <span className="l">ready to publish</span>
          </div>
        </Card>
        <Card>
          <div className="stat">
            <span className="n">{done.length}</span>
            <span className="l">published</span>
          </div>
        </Card>
      </div>
      <Card title="Content calendar">
        {!list.data ? (
          <Loading />
        ) : byDate.length === 0 ? (
          <Empty title="Nothing assigned right now">When the owner approves a Reel and assigns it to you, it appears here.</Empty>
        ) : (
          byDate.map((i) => (
            <div key={i.id} className="list-row" style={{ cursor: 'pointer' }} onClick={() => setOpen(i.id)}>
              <div className="grow">
                <div>{i.title}</div>
                <div className="faint" style={{ fontSize: 11.5 }}>{i.scheduled_for ? `Planned for ${fmtDate(i.scheduled_for)}` : 'No date set'}</div>
              </div>
              <StatusChip s={i.status} />
            </div>
          ))
        )}
      </Card>
      <ContentDrawer id={open} owner={false} onClose={() => setOpen(null)} onChange={list.reload} />
    </div>
  );
}

export function PublishedHistory() {
  const r = usePoll(() => api.get<{ id: string; instagram_post_url: string; published_at: string; notes: string | null; content_items: { title: string } | null }[]>('/api/social/published'), 30000);
  if (r.error && !r.data) return <ErrorBox error={r.error} retry={r.reload} />;
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Social media workspace</span>
          <h1 style={{ marginTop: 8 }}>Published history</h1>
          <p>Every Reel recorded as published, with its Instagram link.</p>
        </div>
      </div>
      <Card>
        {!r.data ? (
          <Loading />
        ) : r.data.length === 0 ? (
          <Empty title="Nothing published yet" />
        ) : (
          r.data.map((p) => (
            <div key={p.id} className="list-row">
              <div className="grow">
                <div>{p.content_items?.title ?? 'Reel'}</div>
                <a href={p.instagram_post_url} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
                  {p.instagram_post_url}
                </a>
                {p.notes && <div className="faint" style={{ fontSize: 11.5 }}>{p.notes}</div>}
              </div>
              <span className="faint">{fmtDateTime(p.published_at)}</span>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}
