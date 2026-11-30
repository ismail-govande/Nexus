import type { Action } from '../permissions/index.js';

export type AgentDef = {
  id: string;
  name: string;
  role: string;
  phase: number;
  built: boolean;
  /** Maximum actions this agent may take. External actions are never listed: they need a human. */
  allowed: Action[];
};

/** The NEXUS agent roster. `built` agents run today; the rest show their phase in the UI. */
export const AGENTS: AgentDef[] = [
  { id: 'nexus-orchestrator', name: 'NEXUS', role: 'Understands requests, delegates to specialist agents, keeps business memory', phase: 1, built: true, allowed: ['chat.use', 'leads.read', 'leads.run', 'memory.write', 'agents.read'] },
  { id: 'lead-hunter', name: 'Lead Hunter', role: 'Finds real, active USA-first businesses with no identified official website', phase: 2, built: true, allowed: ['leads.read', 'leads.run', 'leads.import'] },
  { id: 'website-verifier', name: 'Website Verifier', role: 'Independently re-checks website status: domain probes, source reachability, contradictions', phase: 2, built: true, allowed: ['leads.read', 'leads.update'] },
  { id: 'lead-scorer', name: 'Lead Scorer', role: 'Configurable 100-point internal ranking (not a sales prediction)', phase: 2, built: true, allowed: ['leads.read', 'leads.update'] },
  { id: 'report-writer', name: 'Report Writer', role: 'Daily lead report (Markdown, JSON) and CSV export', phase: 2, built: true, allowed: ['leads.read', 'leads.export'] },
  { id: 'business-researcher', name: 'Business Researcher', role: 'Deep, sourced research on one business', phase: 3, built: false, allowed: ['leads.read', 'leads.update'] },
  { id: 'website-auditor', name: 'Website Auditor', role: 'Audits existing sites; opportunity assessments for no-website businesses', phase: 3, built: false, allowed: ['leads.read', 'leads.update'] },
  { id: 'research-agent', name: 'Research Agent', role: 'Web design trends, markets, competitor positioning', phase: 3, built: false, allowed: ['leads.read'] },
  { id: 'strategy-agent', name: 'Strategy Agent', role: 'Business-specific website strategy', phase: 3, built: false, allowed: ['leads.read'] },
  { id: 'proposal-agent', name: 'Proposal Agent', role: 'Proposals from configurable pricing rules (USD/INR), founder-editable', phase: 3, built: false, allowed: ['leads.read'] },
  { id: 'crm-agent', name: 'CRM Agent', role: 'Pipeline, follow-ups, activity timeline', phase: 4, built: false, allowed: ['leads.read', 'leads.update'] },
  { id: 'cold-email-agent', name: 'Cold Email Agent', role: 'Drafts personalised email; sends only after approval', phase: 4, built: false, allowed: ['leads.read'] },
  { id: 'whatsapp-agent', name: 'WhatsApp Agent', role: 'Official WhatsApp Business Platform drafts and replies after approval', phase: 4, built: false, allowed: ['leads.read'] },
  { id: 'voice-calling-agent', name: 'Voice Calling Agent', role: 'Call briefs; approved, disclosed AI calls one at a time', phase: 4, built: false, allowed: ['leads.read'] },
  { id: 'personal-assistant', name: 'Personal Assistant', role: 'Tasks, calendar, reminders, daily briefing', phase: 6, built: false, allowed: ['leads.read'] },
  { id: 'social-media-manager', name: 'Social Media Manager', role: 'The Creator Loom Instagram planning; never auto-publishes', phase: 7, built: false, allowed: ['leads.read'] },
  { id: 'scriptwriter', name: 'Scriptwriter', role: 'Scripts for The Creator Loom’s own marketing', phase: 7, built: false, allowed: [] },
  { id: 'voice-producer', name: 'Voice Producer', role: 'ElevenLabs voiceovers for internal marketing', phase: 7, built: false, allowed: [] },
  { id: 'video-producer', name: 'Video Producer', role: 'Remotion Reels for internal marketing only', phase: 7, built: false, allowed: [] },
  { id: 'quality-controller', name: 'Quality Controller', role: 'Flags unsupported claims, missing sources, spelling and compliance issues', phase: 3, built: false, allowed: ['leads.read'] },
];

export function getAgent(id: string): AgentDef | undefined {
  return AGENTS.find((a) => a.id === id);
}
