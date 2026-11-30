import { z } from 'zod';

export const NOT_FOUND = 'Not publicly found';

export const WebsiteStatus = z.enum(['NO_WEBSITE_FOUND', 'SOCIAL_MEDIA_ONLY', 'WEBSITE_EXISTS', 'UNCERTAIN']);
export const SourceKind = z.enum(['maps', 'directory', 'social', 'search', 'official', 'review', 'news', 'government', 'other']);

/** Shown wherever the researcher left the (advisory) opportunity analysis empty. Never invented. */
export const NOT_PROVIDED = 'Not provided by the researcher';
/**
 * The opportunity analysis is sales guidance, not a fact about the business. A short or missing value must
 * never throw away a researched business (that once discarded 6 of 8 candidates over "N/A"), so it is
 * recorded as NOT_PROVIDED and the lead is flagged as missing that analysis.
 */
const advisory = (min: number) => z.string().trim().transform((v) => (v.length >= min ? v : NOT_PROVIDED)).default(NOT_PROVIDED);
const advisoryList = z.array(z.string().trim().min(1)).default([]);

const maybe = z.string().trim().min(1);
const url = z.string().trim().regex(/^https?:\/\/[^\s]+$/i, 'must be an http(s) URL');

export const LeadCandidate = z.object({
  name: z.string().trim().min(2),
  industry: z.string().trim().min(2),
  category: maybe,
  country: z.string().trim().min(2),
  state: z.string().trim().min(2),
  city: z.string().trim().min(2),
  address: maybe,
  description: maybe,
  services: z.array(z.string().trim().min(1)),
  phone: maybe,
  email: maybe,
  instagramUrl: maybe,
  facebookUrl: maybe,
  linkedinUrl: maybe,
  contactPageUrl: maybe,
  googleMapsUrl: maybe,
  directoryLinks: z.array(url),
  socialActivity: maybe,
  reputation: maybe,
  /** Why we believe the business is active now (e.g. reviews in 2026, recent posts, open hours listed). */
  activeEvidence: z.string().trim().min(10),
  websiteStatus: WebsiteStatus,
  websiteUrl: z.string().trim().nullable(),
  /** Every website check the researcher performed (searches, listing website fields, domain guesses). */
  websiteChecks: z
    .array(
      z.object({
        method: z.enum(['search', 'listing', 'social', 'domain', 'maps']),
        queryOrUrl: z.string().trim().min(2),
        finding: z.string().trim().min(2),
      }),
    )
    .min(1),
  sources: z
    .array(
      z.object({
        url,
        title: maybe,
        kind: SourceKind,
        supports: z.string().trim().min(2),
      }),
    )
    .min(1),
  opportunity: z.preprocess(
    (v) => (v && typeof v === 'object' ? v : {}),
    z.object({
      whyWebsite: advisory(10),
      suggestedStructure: advisoryList,
      recommendedFeatures: advisoryList,
      opportunity: advisory(5),
      outreachAngle: advisory(5),
    }),
  ),
  confidence: z.enum(['high', 'medium', 'low']),
  /** Statements that are inferences rather than verified facts. */
  inferred: z.array(z.string().trim().min(2)),
  missing: z.array(z.string().trim().min(2)),
});
export type LeadCandidate = z.infer<typeof LeadCandidate>;

export const ResearchBatch = z.object({
  candidates: z.array(LeadCandidate),
  limitations: z.array(z.string()),
});
export type ResearchBatch = z.infer<typeof ResearchBatch>;

/**
 * JSON Schema handed to Claude for structured output (kept to the widely supported subset:
 * type/properties/required/additionalProperties/enum/items). zod above is the stricter validator.
 */
const s = (type: string, extra: Record<string, unknown> = {}) => ({ type, ...extra });
const str = s('string');
const strArr = s('array', { items: str });
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const RESEARCH_BATCH_JSON_SCHEMA = obj({
  candidates: s('array', {
    items: obj({
      name: str,
      industry: str,
      category: str,
      country: str,
      state: str,
      city: str,
      address: str,
      description: str,
      services: strArr,
      phone: str,
      email: str,
      instagramUrl: str,
      facebookUrl: str,
      linkedinUrl: str,
      contactPageUrl: str,
      googleMapsUrl: str,
      directoryLinks: strArr,
      socialActivity: str,
      reputation: str,
      activeEvidence: str,
      websiteStatus: s('string', { enum: WebsiteStatus.options }),
      websiteUrl: { anyOf: [str, s('null')] },
      websiteChecks: s('array', { items: obj({ method: s('string', { enum: ['search', 'listing', 'social', 'domain', 'maps'] }), queryOrUrl: str, finding: str }) }),
      sources: s('array', { items: obj({ url: str, title: str, kind: s('string', { enum: SourceKind.options }), supports: str }) }),
      opportunity: obj({ whyWebsite: str, suggestedStructure: strArr, recommendedFeatures: strArr, opportunity: str, outreachAngle: str }),
      confidence: s('string', { enum: ['high', 'medium', 'low'] }),
      inferred: strArr,
      missing: strArr,
    }),
  }),
  limitations: strArr,
});

export const isNotFound = (v: string | null | undefined) => !v || v.trim() === '' || v.trim().toLowerCase() === NOT_FOUND.toLowerCase() || /^(n\/?a|none|unknown|not found)$/i.test(v.trim());
