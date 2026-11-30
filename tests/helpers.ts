import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Net } from '../packages/lead-generation/verifier.js';
import type { LeadCandidate } from '../packages/lead-generation/schema.js';

/** Every test file gets its own throwaway data directory — tests never touch data/ or the live database. */
export function useTempData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-test-'));
  process.env.NEXUS_DATA_DIR = dir;
  return dir;
}

/** Offline network: nothing resolves unless listed. */
export function fakeNet(opts: { resolves?: string[]; pages?: Record<string, string> } = {}): Net {
  return {
    resolve: async (d) => (opts.resolves ?? []).includes(d),
    fetchText: async (url) => {
      const host = new URL(url).hostname;
      const text = opts.pages?.[host];
      return text === undefined ? null : { status: 200, text, finalUrl: url };
    },
  };
}

/**
 * A TEST FIXTURE (not a real business, never saved outside a temp database). Used only to exercise the
 * validation, verification, scoring and de-duplication code paths.
 */
export function fixtureCandidate(over: Partial<LeadCandidate> = {}): LeadCandidate {
  return {
    name: 'Fixture Studio Alpha',
    industry: 'Architecture firms',
    category: 'Architecture firm',
    country: 'United States',
    state: 'Texas',
    city: 'Austin',
    address: 'Not publicly found',
    description: 'Test fixture business used by unit tests only.',
    services: ['Residential design'],
    phone: '(512) 555-0142',
    email: 'Not publicly found',
    instagramUrl: 'https://www.instagram.com/fixture.alpha',
    facebookUrl: 'Not publicly found',
    linkedinUrl: 'Not publicly found',
    contactPageUrl: 'Not publicly found',
    googleMapsUrl: 'https://maps.google.com/?cid=1',
    directoryLinks: ['https://directory-one.example/fixture-alpha'],
    socialActivity: 'Posts weekly',
    reputation: '4.8 stars',
    activeEvidence: 'Reviews dated within the last month on the maps listing.',
    websiteStatus: 'NO_WEBSITE_FOUND',
    websiteUrl: null,
    websiteChecks: [
      { method: 'search', queryOrUrl: 'Fixture Studio Alpha Austin website', finding: 'No official website in results' },
      { method: 'listing', queryOrUrl: 'https://maps.google.com/?cid=1', finding: 'Website field empty' },
    ],
    sources: [
      { url: 'https://maps.google.com/?cid=1', title: 'Maps listing', kind: 'maps', supports: 'exists and active' },
      { url: 'https://directory-one.example/fixture-alpha', title: 'Directory', kind: 'directory', supports: 'address and phone' },
    ],
    opportunity: { whyWebsite: 'Relies on a maps listing and Instagram only.', suggestedStructure: ['Home', 'Projects', 'Contact'], recommendedFeatures: ['Enquiry form'], opportunity: 'Portfolio site', outreachAngle: 'Help clients find past projects' },
    confidence: 'high',
    inferred: ['Industry fit inferred from category'],
    missing: ['Email'],
    ...over,
  };
}
