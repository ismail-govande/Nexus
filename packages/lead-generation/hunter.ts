import { getLlm } from '../integrations/llm/index.js';
import { dateInTz } from '../config/index.js';
import { RESEARCH_BATCH_JSON_SCHEMA, type ResearchBatch } from './schema.js';
import type { Target } from './coverage.js';

export const LEAD_HUNTER_SYSTEM = `You are the NEXUS Lead Hunter for The Creator Loom, a premium website design and development studio.
Your job: find REAL, currently operating businesses that have NO official website, so the studio can offer to build one.

Hard rules
- Only real businesses you found in sources you actually opened in this session. Never invent a business, name, phone, email, address, social profile or website.
- Business contact information only: business phone, business email, business social profiles, business address as publicly listed. Never collect personal/home addresses, personal mobile numbers of individuals, or anything about private people.
- Write "Not publicly found" for any field you could not find. Never guess.
- A Google Maps listing, Yelp page, Instagram, Facebook, Linktree or any directory listing is NOT an official website.
- Website verification for EACH candidate (record every check in websiteChecks):
  1. search "<business name> <city>" and "<business name> <city> <state> website";
  2. look at the website field on its Google/Yelp/Yellow Pages/BBB/Facebook/Instagram listing where visible;
  3. check whether an obvious own domain exists (e.g. businessname.com) when you can.
  If ANY official domain associated with the business exists, set websiteStatus WEBSITE_EXISTS and put it in websiteUrl (still return it — exclusions are recorded so they are not researched again).
  NO_WEBSITE_FOUND = no official site after these checks. SOCIAL_MEDIA_ONLY = operates through social profiles, no official site. UNCERTAIN = not enough evidence.
- Active-business evidence is required (e.g. reviews or posts dated 2025–2026, listed opening hours, recent activity). Skip businesses marked permanently closed.
- Cite at least two different sources per candidate; for each source say which fields it supports.
- Mark inferences (e.g. the opportunity analysis) in "inferred". Observed facts come from sources.
- Opportunity fields are recommendations for a website the studio could build — specific to this business, no invented statistics, results or guarantees.
- Do not contact anyone. Research only.`;

export function buildBatchPrompt(t: Target, n: number, exclude: string[]): string {
  return `Date: ${dateInTz()} (Asia/Kolkata). Market: ${t.city}, ${t.state}, ${t.country}. Industry: ${t.industry}.

Find up to ${n} real, active ${t.industry.toLowerCase()} in or around ${t.city}, ${t.state} that appear to have NO official website. Good discovery routes: Google Maps/Business results, Yelp, Yellow Pages, BBB, local directories, Instagram/Facebook business pages, local news. Prefer established businesses with reviews and a public phone number or business social profile.

Research every candidate as the system prompt requires and return them all (qualified or not) in "candidates". Use "${t.industry}" as the industry and "${t.country}" as the country.
${exclude.length ? `\nAlready researched in this city — do NOT return these again:\n${exclude.slice(0, 80).map((e) => `- ${e}`).join('\n')}\n` : ''}
Put anything you could not access (login walls, blocked pages) in "limitations".

Work budget: aim to finish in about 12 minutes and no more than about 40 searches or page opens. If this market is saturated (most businesses you find already have an official website), do not keep searching to reach ${n} — stop and return what you have verified, including the businesses you excluded, even if that is fewer than ${n} or only exclusions. An honest short list is the goal; never stretch to reach a number.`;
}

export async function researchBatch(t: Target, n: number, exclude: string[], opts: { onProgress?: (s: string) => void; signal?: AbortSignal } = {}) {
  const llm = getLlm();
  const r = await llm.research<ResearchBatch>({
    system: LEAD_HUNTER_SYSTEM,
    prompt: buildBatchPrompt(t, n, exclude),
    schema: RESEARCH_BATCH_JSON_SCHEMA,
    effort: 'high',
    maxSearches: 60,
    timeoutMs: 25 * 60 * 1000,
    onProgress: opts.onProgress,
    signal: opts.signal,
  });
  return { ...r, provider: llm.id };
}
