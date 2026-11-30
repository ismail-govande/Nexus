import { describe, expect, it } from 'vitest';
import { fakeNet, fixtureCandidate, useTempData } from './helpers.js';

useTempData();
const { getDb } = await import('../packages/database/index.js');
const S = await import('../packages/lead-generation/store.js');
const Sc = await import('../packages/lead-generation/scoring.js');
const U = await import('../packages/lead-generation/util.js');
const R = await import('../packages/lead-generation/report.js');
const ctx = { runId: null, provider: 'unit-test', actor: 'test', net: fakeNet() };

describe('ingest pipeline', () => {
  it('saves a qualified lead with sources, checks and history', async () => {
    getDb();
    const r = await S.ingestCandidate(fixtureCandidate(), ctx);
    expect(r.outcome).toBe('qualified');
    if (r.outcome !== 'qualified') return;
    const lead = S.getLead(r.businessId)!;
    expect(lead.list).toBe('primary');
    expect(lead.sources.length).toBe(2);
    expect(lead.websiteChecks.length).toBeGreaterThanOrEqual(2);
    expect(lead.score).toBeGreaterThan(0);
    expect(lead.score).toBeLessThanOrEqual(100);
  });
  it('rejects duplicates by name+city, phone and Instagram', async () => {
    expect((await S.ingestCandidate(fixtureCandidate(), ctx)).outcome).toBe('duplicate');
    expect((await S.ingestCandidate(fixtureCandidate({ name: 'Different Name', instagramUrl: 'https://instagram.com/other' }), ctx)).outcome).toBe('duplicate'); // same phone
    expect((await S.ingestCandidate(fixtureCandidate({ name: 'Another Firm', phone: '(512) 555-0199', instagramUrl: 'https://www.instagram.com/fixture.alpha/' }), ctx)).outcome).toBe('duplicate');
  });
  it('rejects structurally invalid candidates (no sources, short evidence)', async () => {
    const r = await S.ingestCandidate({ ...fixtureCandidate({ name: 'Invalid One', phone: '(512) 555-0111' }), sources: [], activeEvidence: 'x' }, ctx);
    expect(r.outcome).toBe('invalid');
  });
  it('keeps a website-exists business out of the qualified list but remembers it', async () => {
    const r = await S.ingestCandidate(fixtureCandidate({ name: 'Has A Site Co', phone: '(512) 555-0122', instagramUrl: 'https://instagram.com/hasasite', websiteUrl: 'https://hasasite.example' }), ctx);
    expect(r.outcome).toBe('excluded_website');
    const again = await S.ingestCandidate(fixtureCandidate({ name: 'Has A Site Co', phone: '(512) 555-0122' }), ctx);
    expect(again.outcome).toBe('duplicate');
    expect(S.leadStats().totals.excludedWebsite).toBe(1);
  });
  it('lists only qualified leads in the primary list', () => {
    const rows = S.listLeads({ list: 'primary' });
    expect(rows.every((r) => r.website_status !== 'WEBSITE_EXISTS')).toBe(true);
    expect(rows.length).toBe(1);
  });
  it('records every candidate in research history', () => {
    const n = (getDb().prepare('SELECT COUNT(*) n FROM research_history').get() as { n: number }).n;
    expect(n).toBeGreaterThanOrEqual(4);
  });
  it('searches by name, industry and phone', () => {
    expect(S.listLeads({ list: 'primary', q: 'architecture' }).length).toBe(1);
    expect(S.listLeads({ list: 'primary', q: '555-0142' }).length).toBe(1);
    expect(S.listLeads({ list: 'primary', q: 'zzz' }).length).toBe(0);
  });
  it('updates CRM stage with an activity record', () => {
    const row = S.listLeads({ list: 'primary' })[0];
    S.updateLead(row.id, { stage: 'Contacted' }, 'user:test');
    expect(S.getLead(row.id)!.stage).toBe('Contacted');
    expect((S.getLead(row.id)!.activities as { kind: string }[]).some((a) => a.kind === 'stage')).toBe(true);
  });
});

describe('scoring', () => {
  it('stays within 0-100 and ranks priority industries higher', () => {
    const a = Sc.scoreCandidate(fixtureCandidate(), 'NO_WEBSITE_FOUND');
    const b = Sc.scoreCandidate(fixtureCandidate({ industry: 'Underwater basket weaving' }), 'NO_WEBSITE_FOUND');
    expect(a.total).toBeLessThanOrEqual(100);
    expect(a.total).toBeGreaterThan(b.total);
  });
  it('rejects weights that do not sum to 100', () => {
    expect(() => Sc.setWeights({ active: 50, industry: 50, noWebsite: 50, presence: 0, contact: 0, opportunity: 0 })).toThrow();
  });
});

describe('csv', () => {
  it('neutralises spreadsheet formulas and quotes properly', () => {
    expect(U.csvEscape('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(U.csvEscape('a,b')).toBe('"a,b"');
    expect(U.csvEscape(null)).toBe('');
  });
  it('exports leads', () => {
    const csv = R.leadsToCsv(S.listLeads({ list: 'primary' }));
    expect(csv.split('\n')[0]).toMatch(/name/i);
    expect(csv).toContain('Fixture Studio Alpha');
  });
});
