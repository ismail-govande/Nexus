/** The single source of truth for what is real in NEXUS. Statuses are only changed after a feature is tested. */
export type Status = 'AVAILABLE' | 'IN_DEVELOPMENT' | 'COMING' | 'REQUIRES_SETUP' | 'BLOCKED';

export const STATUS_LABEL: Record<Status, string> = {
  AVAILABLE: 'Available',
  IN_DEVELOPMENT: 'In development',
  COMING: 'Coming',
  REQUIRES_SETUP: 'Requires setup',
  BLOCKED: 'Blocked',
};
export const STATUS_TONE: Record<Status, 'green' | 'blue' | 'amber' | 'red' | undefined> = {
  AVAILABLE: 'green',
  IN_DEVELOPMENT: 'blue',
  COMING: undefined,
  REQUIRES_SETUP: 'amber',
  BLOCKED: 'red',
};

export type Feature = { name: string; status: Status; note?: string };
export type Phase = { n: number; title: string; features: Feature[] };

export const PHASES: Phase[] = [
  {
    n: 1,
    title: 'Foundation',
    features: [
      { name: 'Project recovery and structure', status: 'AVAILABLE' },
      { name: 'Local owner authentication', status: 'AVAILABLE', note: 'Hosted accounts arrive with Phase 2 and 3.' },
      { name: 'Database (SQLite, migrations, audit log)', status: 'AVAILABLE' },
      { name: 'Chat and orchestrator', status: 'AVAILABLE', note: 'Needs a Claude connection for full answers; works offline in command mode.' },
      { name: 'State-aware assistant interface', status: 'AVAILABLE' },
      { name: 'NEXUS branding', status: 'AVAILABLE', note: 'Packaged macOS app naming needs an installer build (not set up).' },
    ],
  },
  {
    n: 2,
    title: 'Role system',
    features: [
      { name: 'Database schema, roles and security policies', status: 'AVAILABLE', note: 'Applied to Supabase on 2026-11-23 and verified: security advisor clean.' },
      { name: 'Owner and Social Media Manager roles in the app', status: 'AVAILABLE', note: 'Verified live (2026-11-23): owner and employee sign-in; 36 owner routes refused to the employee from her real session.' },
      { name: 'Email invitations and password setup', status: 'IN_DEVELOPMENT', note: 'Verified live end to end on this computer. A remote employee needs NEXUS online and a custom email service (Phase 3).' },
      { name: 'Restricted Social Media workspace', status: 'IN_DEVELOPMENT', note: 'Built; the employee sees only her workspace (verified live). Reel upload, preview, download and publishing not yet tried live.' },
      { name: 'Role security tests', status: 'IN_DEVELOPMENT', note: '119 database tests pass; live structure verified. End-to-end tests through the app come with the app role system.' },
    ],
  },
  {
    n: 3,
    title: 'Production infrastructure',
    features: [
      { name: 'Supabase Auth and PostgreSQL', status: 'IN_DEVELOPMENT', note: 'Project created and schema applied. The app does not use it yet.' },
      { name: 'Private GitHub repository', status: 'REQUIRES_SETUP', note: 'Nothing is committed yet; needs your approval.' },
      { name: 'Netlify frontend deployment', status: 'REQUIRES_SETUP' },
      { name: 'Persistent backend and scheduler hosting', status: 'COMING' },
      { name: 'Secure file storage', status: 'COMING' },
    ],
  },
  {
    n: 4,
    title: 'Business intelligence',
    features: [
      { name: 'Daily lead engine (USA first)', status: 'IN_DEVELOPMENT', note: 'Works end to end and is tested. Live yield is still low, so the 20 per day target is not met yet.' },
      { name: 'Independent website verification', status: 'AVAILABLE' },
      { name: 'Lead database, scoring and reports', status: 'AVAILABLE' },
      { name: 'Redesign opportunity list', status: 'COMING' },
      { name: 'Website audits', status: 'COMING' },
      { name: 'Strategy and proposals', status: 'COMING' },
      { name: 'Full CRM pipeline board', status: 'IN_DEVELOPMENT', note: 'Stages and follow-ups exist in the Lead Database.' },
    ],
  },
  { n: 5, title: 'Voice assistant', features: [{ name: 'Speech recognition and ElevenLabs voice', status: 'COMING' }, { name: 'Streaming conversation and interruption', status: 'COMING' }, { name: 'Wake word', status: 'COMING' }] },
  {
    n: 6,
    title: 'Sales automation',
    features: [
      { name: 'Cold email (approval before every send)', status: 'COMING' },
      { name: 'WhatsApp Business Platform', status: 'COMING' },
      { name: 'AI calling with human handoff', status: 'COMING' },
      { name: 'Follow-up automation', status: 'COMING' },
    ],
  },
  { n: 7, title: 'NEXUS Vision', features: [{ name: 'MediaPipe hand gestures', status: 'COMING' }, { name: 'Face and speaker verification (explicit enrolment)', status: 'COMING' }] },
  { n: 8, title: 'Personal assistant', features: [{ name: 'Tasks, calendar and reminders', status: 'COMING' }, { name: 'Daily briefings and memory', status: 'COMING' }] },
  { n: 9, title: 'Social media', features: [{ name: 'Content research, scripts and voiceovers', status: 'COMING' }, { name: 'Reel production and quality control', status: 'COMING' }, { name: 'Owner approval and employee workspace', status: 'COMING' }] },
  { n: 10, title: 'Analytics and stability', features: [{ name: 'Business analytics', status: 'COMING' }, { name: 'End-to-end testing and performance', status: 'COMING' }] },
  { n: 11, title: 'NEXUS Finance (documented only)', features: [{ name: 'Payments, invoices, subscriptions and financial reports', status: 'COMING', note: 'Not started. Specified in docs/FUTURE_ROADMAP.md.' }] },
];

export const phaseStatus = (n: number): Status => {
  const p = PHASES.find((x) => x.n === n);
  if (!p) return 'COMING';
  const s = p.features.map((f) => f.status);
  if (s.every((x) => x === 'AVAILABLE')) return 'AVAILABLE';
  if (s.some((x) => x === 'BLOCKED')) return 'BLOCKED';
  if (s.some((x) => x === 'AVAILABLE' || x === 'IN_DEVELOPMENT')) return 'IN_DEVELOPMENT';
  if (s.some((x) => x === 'REQUIRES_SETUP')) return 'REQUIRES_SETUP';
  return 'COMING';
};
