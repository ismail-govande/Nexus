-- NEXUS migration 7 of 7: agent registry (reference data)
-- Purpose: the agents NEXUS knows about. Generated from packages/agent-orchestrator/agents.ts so the database and the
-- code agree. Phase numbers follow the 11-phase roadmap. `built` is true only for agents that exist and are tested.
-- Adding a future agent is one INSERT here (or from the app); no schema change, no new policy: tasks, sub-tasks,
-- dependencies, logs, approvals and outputs already reference agents(id).
-- max_risk is the most an agent may do on its own. Anything that reaches another person needs an approval.
-- Depends on: migration 3 (agents).

insert into public.agents (id, name, role, phase, built, max_risk, tool_scopes) values
  ('nexus-orchestrator', 'NEXUS', 'Understands requests, delegates to specialist agents, keeps business memory', 1, true, 'write', array['chat.use', 'leads.read', 'leads.run', 'memory.write', 'agents.read']::text[]),
  ('lead-hunter', 'Lead Hunter', 'Finds real, active USA-first businesses with no identified official website', 4, true, 'research', array['leads.read', 'leads.run', 'leads.import']::text[]),
  ('website-verifier', 'Website Verifier', 'Independently re-checks website status: domain probes, source reachability, contradictions', 4, true, 'write', array['leads.read', 'leads.update']::text[]),
  ('lead-scorer', 'Lead Scorer', 'Configurable 100-point internal ranking (not a sales prediction)', 4, true, 'write', array['leads.read', 'leads.update']::text[]),
  ('report-writer', 'Report Writer', 'Daily lead report (Markdown, JSON) and CSV export', 4, true, 'write', array['leads.read', 'leads.export']::text[]),
  ('business-researcher', 'Business Researcher', 'Deep, sourced research on one business', 4, false, 'research', array['leads.read', 'leads.update']::text[]),
  ('website-auditor', 'Website Auditor', 'Audits existing sites; opportunity assessments for no-website businesses', 4, false, 'research', array['leads.read', 'leads.update']::text[]),
  ('research-agent', 'Research Agent', 'Web design trends, markets, competitor positioning', 4, false, 'research', array['leads.read']::text[]),
  ('strategy-agent', 'Strategy Agent', 'Business-specific website strategy', 4, false, 'read', array['leads.read']::text[]),
  ('proposal-agent', 'Proposal Agent', 'Proposals from configurable pricing rules (USD/INR), founder-editable', 4, false, 'write', array['leads.read']::text[]),
  ('crm-agent', 'CRM Agent', 'Pipeline, follow-ups, activity timeline', 4, false, 'write', array['leads.read', 'leads.update']::text[]),
  ('cold-email-agent', 'Cold Email Agent', 'Drafts personalised email; sends only after approval', 6, false, 'write', array['leads.read']::text[]),
  ('whatsapp-agent', 'WhatsApp Agent', 'Official WhatsApp Business Platform drafts and replies after approval', 6, false, 'write', array['leads.read']::text[]),
  ('voice-calling-agent', 'Voice Calling Agent', 'Call briefs; approved, disclosed AI calls one at a time', 6, false, 'write', array['leads.read']::text[]),
  ('personal-assistant', 'Personal Assistant', 'Tasks, calendar, reminders, daily briefing', 8, false, 'write', array['leads.read']::text[]),
  ('social-media-manager', 'Social Media Manager', 'The Creator Loom Instagram planning; never auto-publishes', 9, false, 'write', array['leads.read']::text[]),
  ('scriptwriter', 'Scriptwriter', 'Scripts for The Creator Loom’s own marketing', 9, false, 'write', '{}'::text[]),
  ('voice-producer', 'Voice Producer', 'ElevenLabs voiceovers for internal marketing', 9, false, 'write', '{}'::text[]),
  ('video-producer', 'Video Producer', 'Remotion Reels for internal marketing only', 9, false, 'write', '{}'::text[]),
  ('quality-controller', 'Quality Controller', 'Flags unsupported claims, missing sources, spelling and compliance issues', 9, false, 'read', array['leads.read']::text[])
on conflict (id) do update
  set name = excluded.name, role = excluded.role, phase = excluded.phase, built = excluded.built,
      max_risk = excluded.max_risk, tool_scopes = excluded.tool_scopes;
