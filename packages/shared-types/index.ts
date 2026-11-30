/** Types shared by the backend and the desktop UI (type-only; no runtime code). */

/** social_media_manager is the restricted employee role (Phase 2): it gets an explicit action allow-list, never a risk level. */
export type Role = 'owner' | 'operator' | 'viewer' | 'social_media_manager';

export type IntegrationState = 'connected' | 'disconnected' | 'missing_credentials' | 'error' | 'not_built';

export type IntegrationInfo = {
  key: string;
  name: string;
  purpose: string;
  phase: number;
  state: IntegrationState;
  detail: string;
  lastSuccessAt: string | null;
  lastError: string | null;
  setup: string[];
  canTest: boolean;
};

export type WebsiteStatus = 'NO_WEBSITE_FOUND' | 'SOCIAL_MEDIA_ONLY' | 'WEBSITE_EXISTS' | 'UNCERTAIN';
export type LeadList = 'primary' | 'redesign' | 'excluded' | 'uncertain';

export const CRM_STAGES = [
  'New',
  'Researched',
  'Qualified',
  'Ready for outreach',
  'Contacted',
  'Follow-up required',
  'Replied',
  'Interested',
  'Meeting scheduled',
  'Proposal prepared',
  'Proposal sent',
  'Negotiation',
  'Won',
  'Lost',
  'Not interested',
  'Do not contact',
] as const;
export type CrmStage = (typeof CRM_STAGES)[number];

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
