import { describe, expect, it } from 'vitest';
import { fakeNet, fixtureCandidate, useTempData } from './helpers.js';

// Own database: these tests add leads, which would shift the counts asserted in leads.test.ts
useTempData();
const { getDb } = await import('../packages/database/index.js');
const S = await import('../packages/lead-generation/store.js');
const ctx = { runId: null, provider: 'unit-test', actor: 'test', net: fakeNet() };

describe('advisory opportunity copy and retryable rejections (live run 2, Tampa)', () => {
  it('seeds a database', () => {
    getDb();
  });
  it('does not discard a researched business over advisory opportunity copy ("N/A", empty, or missing)', async () => {
    const base = fixtureCandidate({ name: 'Short Copy Co', phone: '(512) 555-0131', instagramUrl: 'https://instagram.com/shortcopy' });
    const shortCopy = { ...base, opportunity: { ...base.opportunity, outreachAngle: 'N/A', opportunity: '', whyWebsite: 'n/a' } };
    const r = await S.ingestCandidate(shortCopy, ctx);
    expect(r.outcome).toBe('qualified'); // the business facts are fine; only the sales copy is missing
    if (r.outcome !== 'qualified') return;
    const lead = S.getLead(r.businessId)!;
    expect(JSON.stringify(lead)).toContain('Not provided by the researcher');
    expect(JSON.stringify(lead)).toMatch(/Opportunity analysis \(not provided/);
    // an excluded (website exists) candidate with "N/A" is excluded, not "invalid"
    const withSite = { ...fixtureCandidate({ name: 'Has Site Short Copy', phone: '(512) 555-0132', instagramUrl: 'https://instagram.com/hsc', websiteUrl: 'https://hsc.example' }), opportunity: undefined };
    expect((await S.ingestCandidate(withSite, ctx)).outcome).toBe('excluded_website');
  });
  it('still rejects real structural problems, says what it received, and allows the name to be retried', async () => {
    const bad = { ...fixtureCandidate({ name: 'Retry Me Cafe', city: 'Austin', phone: '(512) 555-0133', instagramUrl: 'https://instagram.com/retryme' }), activeEvidence: 'x' };
    const r = await S.ingestCandidate(bad, ctx);
    expect(r.outcome).toBe('invalid');
    if (r.outcome !== 'invalid') return;
    expect(r.problems.join(' ')).toMatch(/activeEvidence.*\(got "x"\)/);
    expect(S.knownNamesFor('Austin')).not.toContain('retry me cafe'); // never saved, so not "researched"
    expect(S.knownNamesFor('Austin')).toContain('has site short copy'); // saved ones still are
  });
});
