import { useEffect, useMemo, useState } from 'react';
import { api, fmtDate, fmtDateTime } from '../api';
import { Card, Chip, Drawer, Empty, ErrorBox, Loading, STATE_TONE, usePoll, useToast } from '../components/ui';

type Row = {
  id: string;
  name: string;
  industry: string;
  category: string | null;
  country: string;
  state: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  instagram_url: string | null;
  facebook_url: string | null;
  website_status: string;
  confidence: string;
  research_date: string;
  list: string;
  stage: string;
  score: number;
  archived: number;
  run_id: string | null;
};
type Lead = Row & {
  address: string | null;
  description: string | null;
  linkedin_url: string | null;
  contact_page_url: string | null;
  google_maps_url: string | null;
  social_activity: string | null;
  reputation: string | null;
  website_url: string | null;
  website_notes: string | null;
  verification_date: string;
  provider: string;
  contacted_at: string | null;
  services: string[];
  directoryLinks: string[];
  opportunity: { whyWebsite: string; suggestedStructure: string[]; recommendedFeatures: string[]; opportunity: string; outreachAngle: string } | null;
  inferred: string[];
  missing: string[];
  scoreBreakdown: Record<string, number>;
  sources: { id: string; url: string; title: string | null; kind: string; supports: string | null; http_status: number | null; check_note: string | null }[];
  websiteChecks: { id: string; method: string; query_or_url: string; result: string; evidence: string | null; by: string; at: string }[];
  activities: { id: string; at: string; actor: string; kind: string; content: string }[];
  followUps: { id: string; due_date: string; note: string; status: string }[];
  mapsUrl: string;
  sourceHosts: string[];
};
type Options = { industries: string[]; usStates: string[]; stages: string[] };

const LISTS = [
  ['primary', 'Qualified (no website found)'],
  ['uncertain', 'Uncertain'],
  ['excluded', 'Website found (excluded)'],
] as const;
const NF = 'Not publicly found';
const STATUS_LABEL: Record<string, string> = {
  NO_WEBSITE_FOUND: 'No official website found during research',
  SOCIAL_MEDIA_ONLY: 'Social media only',
  WEBSITE_EXISTS: 'Website exists',
  UNCERTAIN: 'Uncertain',
};

function readRunFilter() {
  const m = window.location.hash.match(/run=([\w-]+)/);
  return m ? m[1] : '';
}

export function LeadDatabase() {
  const [list, setList] = useState<string>('primary');
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [industry, setIndustry] = useState('');
  const [stage, setStage] = useState('');
  const [minScore, setMinScore] = useState('');
  const [researchDate, setResearchDate] = useState('');
  const [runId, setRunId] = useState(readRunFilter());
  const [archived, setArchived] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const opts = usePoll(() => api.get<Options>('/api/leads/options'), 0);

  useEffect(() => {
    const on = () => setRunId(readRunFilter());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const query = useMemo(() => {
    const p = new URLSearchParams({ list, limit: '500' });
    if (q) p.set('q', q);
    if (state) p.set('state', state);
    if (industry) p.set('industry', industry);
    if (stage) p.set('stage', stage);
    if (minScore) p.set('minScore', minScore);
    if (researchDate) p.set('researchDate', researchDate);
    if (runId) p.set('runId', runId);
    if (archived) p.set('archived', '1');
    return p.toString();
  }, [list, q, state, industry, stage, minScore, researchDate, runId, archived]);
  const rows = usePoll(() => api.get<Row[]>(`/api/leads?${query}`), 15000, [query]);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">CRM</span>
          <h1 style={{ marginTop: 8 }}>Lead Database</h1>
          <p>Every lead carries its sources, website checks and evidence. Missing details stay “{NF}” — nothing is guessed.</p>
        </div>
        <a className="btn" href={`/api/leads/export.csv?${query}`} download>
          Export these to CSV
        </a>
      </div>
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <div className="tabs">
          {LISTS.map(([k, l]) => (
            <button key={k} className={list === k ? 'on' : ''} onClick={() => setList(k)}>
              {l}
            </button>
          ))}
        </div>
        <div className="row">
          {runId && (
            <Chip tone="blue">
              Run {runId}{' '}
              <button
                className="icon-btn"
                aria-label="Clear run filter"
                onClick={() => {
                  setRunId('');
                  window.location.hash = '#/leads';
                }}
              >
                ×
              </button>
            </Chip>
          )}
          <label className="row faint" style={{ fontSize: 12 }}>
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
          </label>
        </div>
      </div>
      <div className="filters">
        <input className="input" placeholder="Search name, city, industry, phone…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" value={state} onChange={(e) => setState(e.target.value)} aria-label="State">
          <option value="">All states</option>
          {opts.data?.usStates.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select className="input" value={industry} onChange={(e) => setIndustry(e.target.value)} aria-label="Industry">
          <option value="">All industries</option>
          {opts.data?.industries.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select className="input" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="CRM stage">
          <option value="">All stages</option>
          {opts.data?.stages.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <input className="input" type="number" placeholder="Min score" value={minScore} onChange={(e) => setMinScore(e.target.value)} />
        <input className="input" type="date" value={researchDate} onChange={(e) => setResearchDate(e.target.value)} aria-label="Research date" />
      </div>
      <Card>
        {rows.error && <ErrorBox error={rows.error} retry={rows.reload} />}
        {!rows.data ? (
          <Loading />
        ) : !rows.data.length ? (
          <Empty title="No leads match">Leads appear here after a research run passes verification.</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: '64vh' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Location</th>
                  <th>Website status</th>
                  <th>Contact</th>
                  <th>Score</th>
                  <th>Stage</th>
                  <th>Researched</th>
                </tr>
              </thead>
              <tbody>
                {rows.data.map((r) => (
                  <tr key={r.id} className="link" onClick={() => setOpenId(r.id)}>
                    <td>
                      <div>{r.name}</div>
                      <div className="faint" style={{ fontSize: 11.5 }}>
                        {r.industry}
                      </div>
                    </td>
                    <td>
                      {r.city}, {r.state}
                      <div className="faint" style={{ fontSize: 11.5 }}>
                        {r.country}
                      </div>
                    </td>
                    <td>
                      <Chip tone={r.website_status === 'WEBSITE_EXISTS' ? 'red' : r.website_status === 'UNCERTAIN' ? 'amber' : 'green'}>{STATUS_LABEL[r.website_status] ?? r.website_status}</Chip>
                    </td>
                    <td className="muted" style={{ fontSize: 12 }}>
                      {r.phone && r.phone !== NF ? r.phone : r.email && r.email !== NF ? r.email : r.instagram_url ? 'Instagram' : r.facebook_url ? 'Facebook' : NF}
                    </td>
                    <td>
                      <b>{r.score}</b>
                    </td>
                    <td className="muted">{r.stage}</td>
                    <td className="faint">{fmtDate(r.research_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.data && rows.data.length > 0 && (
          <div className="faint" style={{ fontSize: 11.5, marginTop: 10 }}>
            {rows.data.length} lead{rows.data.length === 1 ? '' : 's'}
          </div>
        )}
      </Card>
      <LeadDrawer id={openId} stages={opts.data?.stages ?? []} onClose={() => setOpenId(null)} onChange={rows.reload} />
    </div>
  );
}

const ext = (u: string | null | undefined) =>
  u && u !== NF && /^https?:\/\//.test(u) ? (
    <a href={u} target="_blank" rel="noreferrer noopener">
      {u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 70)}
    </a>
  ) : (
    <span className="faint">{u || NF}</span>
  );

function LeadDrawer({ id, stages, onClose, onChange }: { id: string | null; stages: string[]; onClose: () => void; onChange: () => void }) {
  const lead = usePoll(() => (id ? api.get<Lead>(`/api/leads/${id}`) : Promise.resolve(null)), 0, [id]);
  const [note, setNote] = useState('');
  const [fu, setFu] = useState({ dueDate: '', note: '' });
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const toast = useToast();
  const d = lead.data;

  const patch = async (body: object, msg: string) => {
    try {
      await api.patch(`/api/leads/${id}`, body);
      toast(msg, 'ok');
      lead.reload();
      onChange();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const addFollowUp = async () => {
    try {
      await api.post(`/api/leads/${id}/follow-ups`, fu);
      setFu({ dueDate: '', note: '' });
      toast('Follow-up added', 'ok');
      lead.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const saveFields = async () => {
    if (!edit) return;
    try {
      await api.patch(`/api/leads/${id}/fields`, edit);
      setEdit(null);
      toast('Details updated (logged in CRM activity)', 'ok');
      lead.reload();
      onChange();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  return (
    <Drawer open={!!id} onClose={onClose}>
      <div className="drawer-head">
        <div>
          <span className="eyebrow">
            {d?.industry ?? 'Lead'} · score {d?.score ?? '—'}
          </span>
          <h2 style={{ marginTop: 6 }}>{d?.name ?? 'Loading…'}</h2>
          {d && (
            <div className="row wrap" style={{ marginTop: 8 }}>
              <Chip tone={d.website_status === 'WEBSITE_EXISTS' ? 'red' : d.website_status === 'UNCERTAIN' ? 'amber' : 'green'}>{STATUS_LABEL[d.website_status]}</Chip>
              <Chip>confidence: {d.confidence}</Chip>
              <Chip>
                {d.city}, {d.state}, {d.country}
              </Chip>
            </div>
          )}
        </div>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          {d && (
            <select className="input" style={{ width: 170 }} value={d.stage} onChange={(e) => patch({ stage: e.target.value }, `Stage → ${e.target.value}`)} aria-label="CRM stage">
              {stages.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          )}
          <button className="btn sm" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="drawer-body">
        {lead.error && <ErrorBox error={lead.error} retry={lead.reload} />}
        {!d ? (
          <Loading />
        ) : (
          <>
            <Card
              title="Business"
              action={
                edit ? (
                  <div className="row">
                    <button className="btn sm ghost" onClick={() => setEdit(null)}>
                      Cancel
                    </button>
                    <button className="btn sm primary" onClick={saveFields}>
                      Save
                    </button>
                  </div>
                ) : (
                  <button className="btn sm ghost" onClick={() => setEdit({ phone: d.phone ?? '', email: d.email ?? '', address: d.address ?? '', instagram_url: d.instagram_url ?? '', facebook_url: d.facebook_url ?? '', linkedin_url: d.linkedin_url ?? '' })}>
                    Edit contact details
                  </button>
                )
              }
            >
              {edit ? (
                <div className="grid-2">
                  {Object.keys(edit).map((k) => (
                    <label key={k} className="field">
                      {k.replace(/_/g, ' ')}
                      <input className="input" value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} />
                    </label>
                  ))}
                  <p className="faint" style={{ fontSize: 11.5, gridColumn: '1 / -1' }}>
                    Only enter details you have verified yourself. Every change is recorded in the CRM activity log.
                  </p>
                </div>
              ) : (
                <dl className="kv">
                  <dt>Description</dt>
                  <dd>{d.description || NF}</dd>
                  <dt>Category</dt>
                  <dd>{d.category || NF}</dd>
                  <dt>Services</dt>
                  <dd>{d.services.length ? d.services.join(', ') : NF}</dd>
                  <dt>Address</dt>
                  <dd>{d.address || NF}</dd>
                  <dt>Phone</dt>
                  <dd>{d.phone || NF}</dd>
                  <dt>Email</dt>
                  <dd>{d.email || NF}</dd>
                  <dt>Instagram</dt>
                  <dd>{ext(d.instagram_url)}</dd>
                  <dt>Facebook</dt>
                  <dd>{ext(d.facebook_url)}</dd>
                  <dt>LinkedIn</dt>
                  <dd>{ext(d.linkedin_url)}</dd>
                  <dt>Contact page</dt>
                  <dd>{ext(d.contact_page_url)}</dd>
                  <dt>Google Maps</dt>
                  <dd>{ext(d.google_maps_url ?? d.mapsUrl)}</dd>
                  <dt>Directories</dt>
                  <dd className="stack" style={{ gap: 4 }}>
                    {d.directoryLinks.length ? d.directoryLinks.map((u) => <span key={u}>{ext(u)}</span>) : NF}
                  </dd>
                  <dt>Social activity</dt>
                  <dd>{d.social_activity || NF}</dd>
                  <dt>Reputation</dt>
                  <dd>{d.reputation || NF}</dd>
                  <dt>Inferred</dt>
                  <dd>{d.inferred.length ? d.inferred.join('; ') : 'Nothing inferred'}</dd>
                  <dt>Missing</dt>
                  <dd>{d.missing.length ? d.missing.join('; ') : '—'}</dd>
                </dl>
              )}
            </Card>

            <Card title="Website verification">
              <dl className="kv" style={{ marginBottom: 12 }}>
                <dt>Status</dt>
                <dd>{STATUS_LABEL[d.website_status]}</dd>
                {d.website_url && (
                  <>
                    <dt>Website</dt>
                    <dd>{ext(d.website_url)}</dd>
                  </>
                )}
                <dt>Notes</dt>
                <dd>{d.website_notes || '—'}</dd>
                <dt>Researched</dt>
                <dd>{fmtDate(d.research_date)}</dd>
                <dt>Verified</dt>
                <dd>{fmtDate(d.verification_date)}</dd>
                <dt>Research source</dt>
                <dd className="faint">{d.provider}</dd>
              </dl>
              <div className="table-wrap" style={{ maxHeight: 300 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>By</th>
                      <th>Method</th>
                      <th>Query / URL</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.websiteChecks.map((c) => (
                      <tr key={c.id}>
                        <td className="faint">{c.by}</td>
                        <td>{c.method}</td>
                        <td style={{ overflowWrap: 'anywhere' }}>{/^https?:/.test(c.query_or_url) ? ext(c.query_or_url) : c.query_or_url}</td>
                        <td>
                          {c.result}
                          {c.evidence && (
                            <div className="faint" style={{ fontSize: 11.5 }}>
                              {c.evidence}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title={`Sources (${d.sources.length}) · ${d.sourceHosts.length} distinct sites`}>
              {d.sources.map((s) => (
                <div key={s.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                  <div className="grow">
                    <div>{ext(s.url)}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>
                      {s.kind}
                      {s.supports ? ` · supports: ${s.supports}` : ''}
                    </div>
                  </div>
                  <span className="faint" style={{ fontSize: 11 }}>
                    {s.http_status ? `HTTP ${s.http_status}` : ''} {s.check_note ?? ''}
                  </span>
                </div>
              ))}
            </Card>

            {d.opportunity && (
              <Card title="Website opportunity">
                <dl className="kv">
                  <dt>Why a website</dt>
                  <dd>{d.opportunity.whyWebsite}</dd>
                  <dt>Opportunity</dt>
                  <dd>{d.opportunity.opportunity}</dd>
                  <dt>Suggested pages</dt>
                  <dd>{d.opportunity.suggestedStructure.join(' · ')}</dd>
                  <dt>Features</dt>
                  <dd>{d.opportunity.recommendedFeatures.join(' · ')}</dd>
                  <dt>Outreach angle</dt>
                  <dd>{d.opportunity.outreachAngle}</dd>
                </dl>
              </Card>
            )}

            <div className="grid-2">
              <Card title="Score breakdown">
                {Object.entries(d.scoreBreakdown).map(([k, v]) => (
                  <div key={k} className="list-row">
                    <span>{k}</span>
                    <b>{v}</b>
                  </div>
                ))}
                <p className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
                  Internal ranking only — not a prediction that the business will buy.
                </p>
              </Card>
              <Card title="Follow-ups">
                {d.followUps.map((f) => (
                  <div key={f.id} className="list-row">
                    <span className="grow">{f.note}</span>
                    <span className="faint">
                      {fmtDate(f.due_date)} · {f.status}
                    </span>
                  </div>
                ))}
                <div className="stack" style={{ gap: 8, marginTop: 8 }}>
                  <input className="input" type="date" value={fu.dueDate} onChange={(e) => setFu({ ...fu, dueDate: e.target.value })} aria-label="Follow-up date" />
                  <input className="input" placeholder="What to follow up on" value={fu.note} onChange={(e) => setFu({ ...fu, note: e.target.value })} />
                  <button className="btn sm" disabled={!fu.dueDate || !fu.note.trim()} onClick={addFollowUp}>
                    Add follow-up
                  </button>
                </div>
              </Card>
            </div>

            <Card title="CRM activity">
              <div className="row" style={{ marginBottom: 10 }}>
                <input className="input" placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} />
                <button
                  className="btn sm"
                  disabled={!note.trim()}
                  onClick={async () => {
                    await patch({ note }, 'Note saved');
                    setNote('');
                  }}
                >
                  Save note
                </button>
              </div>
              {d.activities.map((a) => (
                <div key={a.id} className="list-row" style={{ fontSize: 12 }}>
                  <span className="faint" style={{ width: 110 }}>
                    {fmtDateTime(a.at)}
                  </span>
                  <span className="grow">{a.content}</span>
                  <Chip tone={STATE_TONE[a.kind]}>{a.kind}</Chip>
                </div>
              ))}
              <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
                {!d.contacted_at && (
                  <button className="btn sm ghost" onClick={() => patch({ contacted: true }, 'Marked as contacted')} title="Records that you contacted this business yourself. NEXUS never contacts anyone without approval.">
                    I contacted them
                  </button>
                )}
                <button className="btn sm danger" onClick={() => patch({ archived: !d.archived }, d.archived ? 'Restored' : 'Archived')}>
                  {d.archived ? 'Restore lead' : 'Archive lead'}
                </button>
              </div>
            </Card>
          </>
        )}
      </div>
    </Drawer>
  );
}
