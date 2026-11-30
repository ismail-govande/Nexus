import { getDb, json } from '../database/index.js';
import { nowIso } from '../config/index.js';
import { isNotFound, type LeadCandidate } from './schema.js';

/** Configurable weights (Settings → Lead scoring). Must sum to 100. An internal ranking, not a sales prediction. */
export type ScoringWeights = { active: number; industry: number; noWebsite: number; presence: number; contact: number; opportunity: number };
export const DEFAULT_WEIGHTS: ScoringWeights = { active: 20, industry: 20, noWebsite: 25, presence: 10, contact: 10, opportunity: 15 };

export const PRIORITY_INDUSTRIES = [
  'Architecture firms',
  'Interior design studios',
  'Construction companies',
  'Real estate businesses',
  'Premium restaurants',
  'Cafes',
  'Hospitality businesses',
  'Gyms',
  'Fitness studios',
  'Dental clinics',
  'Beauty businesses',
  'Wellness businesses',
  'Automotive dealerships',
  'Premium local brands',
  'Professional service businesses',
];

export function getWeights(): ScoringWeights {
  const row = getDb().prepare("SELECT value_json FROM preferences WHERE key = 'leads.scoring'").get() as { value_json: string } | undefined;
  return row ? json<ScoringWeights>(row.value_json, DEFAULT_WEIGHTS) : DEFAULT_WEIGHTS;
}

export function setWeights(w: ScoringWeights): ScoringWeights {
  const vals = Object.values(w);
  if (vals.some((v) => !Number.isFinite(v) || v < 0)) throw new Error('Weights must be non-negative numbers');
  const total = vals.reduce((a, b) => a + b, 0);
  if (Math.round(total) !== 100) throw new Error(`Weights must add up to 100 (got ${total})`);
  getDb().prepare("INSERT INTO preferences (key, value_json, updated_at) VALUES ('leads.scoring', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at").run(JSON.stringify(w), nowIso());
  return w;
}

const has = (v: string | null | undefined) => !isNotFound(v);

export function industryFit(industry: string): number {
  const i = industry.toLowerCase();
  const idx = PRIORITY_INDUSTRIES.findIndex((p) => {
    const key = p.toLowerCase().replace(/ (firms|studios|companies|businesses|clinics|dealerships|brands)$/, '').replace(/s$/, '');
    return i.includes(key) || key.split(' ').some((k) => k.length > 4 && i.includes(k));
  });
  if (idx < 0) return 0.5;
  return idx < 5 ? 1 : 0.85;
}

/** Deterministic sub-scores (0..1 each) multiplied by the configured weights. */
export function scoreCandidate(c: LeadCandidate, status: LeadCandidate['websiteStatus'], w: ScoringWeights = getWeights()) {
  const recent = /\b(2025|2026)\b/.test(c.activeEvidence) || /(recent|this (week|month)|open (now|today)|hours)/i.test(c.activeEvidence);
  const active = c.activeEvidence.length >= 10 ? (recent ? 1 : 0.6) : 0;
  const industry = industryFit(c.industry);
  const noWebsite = status === 'NO_WEBSITE_FOUND' ? 1 : status === 'SOCIAL_MEDIA_ONLY' ? 0.9 : 0;
  const socialCount = [c.instagramUrl, c.facebookUrl, c.linkedinUrl].filter(has).length;
  const presence = Math.min(1, socialCount * 0.3 + (has(c.googleMapsUrl) ? 0.3 : 0) + Math.min(c.directoryLinks.length, 3) * 0.1 + (has(c.reputation) ? 0.1 : 0));
  const contact = Math.min(1, (has(c.phone) ? 0.5 : 0) + (has(c.email) ? 0.3 : 0) + (socialCount ? 0.2 : 0));
  const o = c.opportunity;
  const opportunity = Math.min(1, (o.suggestedStructure.length >= 4 ? 0.35 : o.suggestedStructure.length * 0.08) + (o.recommendedFeatures.length >= 3 ? 0.35 : o.recommendedFeatures.length * 0.1) + (o.whyWebsite.length > 60 ? 0.15 : 0.05) + (o.outreachAngle.length > 30 ? 0.15 : 0.05));
  const parts = {
    active: Math.round(active * w.active),
    industry: Math.round(industry * w.industry),
    noWebsite: Math.round(noWebsite * w.noWebsite),
    presence: Math.round(presence * w.presence),
    contact: Math.round(contact * w.contact),
    opportunity: Math.round(opportunity * w.opportunity),
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { total: Math.min(100, total), parts, weights: w };
}
