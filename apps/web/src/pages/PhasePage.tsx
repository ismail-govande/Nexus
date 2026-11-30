import { Card, Chip } from '../components/ui';
import { phaseStatus, STATUS_LABEL, STATUS_TONE } from '../roadmap';

const WHAT: Record<string, string[]> = {
  research: ['Sourced business background, services, audience and positioning', 'Social and digital presence review', 'Every statement with a source and date'],
  audits: ['Automated audits of existing sites: design, mobile, performance, accessibility, SEO foundations, trust, CTAs', 'Opportunity assessments for businesses without a website — never a fake audit', 'Observed facts, automated estimates and recommendations kept separate'],
  intelligence: ['Business-specific website strategy', 'Page structure, features, integrations and scope', 'Redesign opportunity list (separate from no-website leads)'],
  calling: ['Retell AI or Vapi + authorised telephony', 'Call brief from verified research, explicit approval per call', 'AI discloses itself, respects refusal and do-not-call, human takeover, summaries'],
  whatsapp: ['Official WhatsApp Business Platform only', 'Approved templates, opt-in respected', 'Drafts → your approval → send → CRM'],
  email: ['Verified public business emails only', 'Personalised drafts, approval before send (Gmail)', 'Suppression list and opt-out tracking'],
  proposals: ['Proposals from configurable pricing rules (USD/INR)', 'Founder edits every price before sharing', 'No invented testimonials, results or guarantees'],
  crm: ['Full pipeline board with all 16 stages', 'Communication history, deal value, revenue', 'Follow-up system (follow-ups can already be added from the Lead Database)'],
  social: ['Planning for The Creator Loom’s own Instagram only', 'Website-design content; no video-editing services', 'Every post needs explicit approval — no auto-publishing'],
  content: ['Scripts, ElevenLabs voiceovers, Remotion Reels for internal marketing', 'Quality control and approval workflow'],
  projects: ['Client project tracking and updates'],
  'assistant-personal': ['Tasks, calendar, reminders, meeting prep', 'Daily briefing and weekly review', 'Never sends invitations or commitments without approval'],
  users: ['Invite employees by email (Supabase Auth); they set their own password', 'Social Media Manager role with a restricted workspace — no leads, CRM, pricing or agents', 'Deactivate / reactivate, last login, activity', 'Restrictions enforced in the backend, database and agent tools, not just hidden in the menu', 'Requires a Supabase project (you create the account)'],
  analytics: ['Leads, replies, meetings, proposals, won/lost, revenue, MRR', 'Daily, weekly and monthly reports from real data only'],
};

export function PhasePage({ item }: { item: { key: string; label: string; phase?: number } }) {
  const st = phaseStatus(item.phase ?? 0);
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Planned · Phase {item.phase}</span>
          <h1 style={{ marginTop: 8 }}>{item.label}</h1>
          <p>This module isn’t built yet, so nothing here pretends to work. It is planned for Phase {item.phase}.</p>
        </div>
        <Chip tone={STATUS_TONE[st]} dot>
          Phase {item.phase}: {STATUS_LABEL[st]}
        </Chip>
      </div>
      <Card title="Planned scope">
        <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-2)', lineHeight: 1.8 }}>
          {(WHAT[item.key] ?? ['Planned']).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </Card>
      <div className="banner blue">
        Available today: Dashboard, NEXUS Assistant, Agents, Daily Lead Generation, Lead Database, Roadmap and Settings. See the <a href="#/roadmap">Roadmap</a> for the real status of everything else.
      </div>
    </div>
  );
}
