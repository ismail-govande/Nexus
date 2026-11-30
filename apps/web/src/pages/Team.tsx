import { useState } from 'react';
import { api, fmtDateTime } from '../api';
import { Card, Chip, Empty, ErrorBox, Loading, usePoll, useToast } from '../components/ui';

type Member = { id: string; email: string; display_name: string | null; role: string; status: string; last_login_at: string | null; deactivated_at: string | null; created_at: string };
type Invitation = { id: string; email: string; status: string; sent_at: string | null; resend_count: number; accepted_at: string | null; expires_at: string; created_at: string };
type Activity = { id: number; at: string; actor_id: string | null; actor_label: string; action: string; target_type: string | null; outcome: string };
type TeamData = { members: Member[]; invitations: Invitation[]; activity: Activity[]; adminConfigured: boolean; inviteRedirect: string };

const tone = (s: string) => (s === 'active' || s === 'accepted' ? 'green' : s === 'deactivated' || s === 'revoked' || s === 'expired' ? 'red' : 'amber') as 'green' | 'red' | 'amber';

/** Owner only. Invitations are sent by Supabase; roles come only from the invitation, never from the person. */
export function Team() {
  const t = usePoll(() => api.get<TeamData>('/api/team'), 20000);
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, 'ok');
      t.reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (t.error && !t.data) {
    return (
      <div className="stack">
        <Head />
        <ErrorBox error={t.error} retry={t.reload} />
      </div>
    );
  }
  if (!t.data) return <Loading />;
  const d = t.data;
  const localOnly = /\/\/(127\.0\.0\.1|localhost)[:/]/.test(d.inviteRedirect);
  const open = d.invitations.filter((i) => ['pending', 'sent'].includes(i.status));
  const employees = d.members.filter((m) => m.role !== 'owner');

  return (
    <div className="stack">
      <Head />
      {!d.adminConfigured && <div className="banner">Inviting and deactivating need SUPABASE_SECRET_KEY in .env (backend only). Viewing works without it.</div>}
      {localOnly && (
        <div className="banner">
          Invitation links open <code className="k">{d.inviteRedirect}</code>, which only works on this computer. Your Social Media Manager will be able to accept an invitation once NEXUS is deployed online (Phase 3). Until then you can test the flow yourself with a second email address. Also add this address to Supabase → Authentication → URL Configuration → Redirect URLs.
        </div>
      )}

      <Card title="Invite a Social Media Manager">
        <form
          className="row wrap"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => api.post('/api/team/invite', { email }), `Invitation sent to ${email}`).then(() => setEmail(''));
          }}
        >
          <input className="input" type="email" required placeholder="name@example.com" style={{ maxWidth: 340 }} value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="btn primary" type="submit" disabled={busy || !d.adminConfigured}>
            Send invitation
          </button>
          <span className="faint" style={{ fontSize: 12 }}>She sets her own password. She will only see the Social Media workspace.</span>
        </form>
      </Card>

      <Card title="Team">
        {employees.length === 0 ? (
          <Empty title="No team members yet">Invite your Social Media Manager above.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Last sign-in</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {employees.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {m.display_name || m.email}
                      {m.display_name && <div className="faint" style={{ fontSize: 11.5 }}>{m.email}</div>}
                    </td>
                    <td>Social Media Manager</td>
                    <td>
                      <Chip tone={tone(m.status)} dot>
                        {m.status}
                      </Chip>
                    </td>
                    <td className="faint">{m.last_login_at ? fmtDateTime(m.last_login_at) : 'Never'}</td>
                    <td style={{ textAlign: 'right' }}>
                      {m.status === 'deactivated' ? (
                        <button className="btn sm" disabled={busy || !d.adminConfigured} onClick={() => run(() => api.post(`/api/team/members/${m.id}/reactivate`), 'Reactivated')}>
                          Reactivate
                        </button>
                      ) : (
                        <button
                          className="btn sm danger"
                          disabled={busy || !d.adminConfigured}
                          onClick={() => window.confirm(`Deactivate ${m.email}? She loses access immediately and her open assignments are cancelled. You can reactivate her later.`) && run(() => api.post(`/api/team/members/${m.id}/deactivate`), 'Deactivated')}
                        >
                          Deactivate
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Invitations">
        {d.invitations.length === 0 ? (
          <span className="faint">No invitations sent yet.</span>
        ) : (
          d.invitations.map((i) => (
            <div key={i.id} className="list-row">
              <div className="grow">
                <div>{i.email}</div>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  {i.sent_at ? `Sent ${fmtDateTime(i.sent_at)}` : `Created ${fmtDateTime(i.created_at)}`}
                  {i.resend_count ? ` · resent ${i.resend_count}×` : ''}
                  {i.accepted_at ? ` · accepted ${fmtDateTime(i.accepted_at)}` : ['pending', 'sent'].includes(i.status) ? ` · expires ${fmtDateTime(i.expires_at)}` : ''}
                </div>
              </div>
              <Chip tone={tone(i.status)} dot>
                {i.status}
              </Chip>
              {['pending', 'sent'].includes(i.status) && (
                <div className="row">
                  <button className="btn sm" disabled={busy || !d.adminConfigured} onClick={() => run(() => api.post(`/api/team/invitations/${i.id}/resend`), 'Invitation resent')}>
                    Resend
                  </button>
                  <button className="btn sm ghost" disabled={busy} onClick={() => window.confirm(`Revoke the invitation for ${i.email}?`) && run(() => api.post(`/api/team/invitations/${i.id}/revoke`), 'Invitation revoked')}>
                    Revoke
                  </button>
                </div>
              )}
            </div>
          ))
        )}
        {open.length > 0 && <p className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>Invitations expire after 7 days. Resending gives a fresh link.</p>}
      </Card>

      <Card title="Recent activity">
        {d.activity.length === 0 ? (
          <span className="faint">No activity yet.</span>
        ) : (
          d.activity.map((a) => (
            <div key={a.id} className="list-row">
              <span>
                <b>{a.actor_label}</b> · {a.action.replace(/^team\./, '').replace(/_/g, ' ')}
                {a.outcome !== 'ok' && <Chip tone="red">{a.outcome}</Chip>}
              </span>
              <span className="faint">{fmtDateTime(a.at)}</span>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}

function Head() {
  return (
    <div className="page-head">
      <div>
        <span className="eyebrow">Owner only</span>
        <h1 style={{ marginTop: 8 }}>Team & Access</h1>
        <p>Invite your Social Media Manager, see when she last signed in, and deactivate or reactivate her account. She can only ever reach the Social Media workspace: the database itself enforces it.</p>
      </div>
    </div>
  );
}
