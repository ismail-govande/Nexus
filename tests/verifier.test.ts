import { describe, expect, it } from 'vitest';
import { fakeNet, fixtureCandidate } from './helpers.js';
import { pageMatchesBusiness, verifyCandidate } from '../packages/lead-generation/verifier.js';
import { candidateDomains, normalizeName, primaryName } from '../packages/lead-generation/normalize.js';

describe('verifier', () => {
  it('qualifies a candidate with no website, two sources, two checks and a contact route', async () => {
    const v = await verifyCandidate(fixtureCandidate(), fakeNet());
    expect(v.list).toBe('primary');
    expect(v.problems).toEqual([]);
  });
  it('excludes when the researcher already recorded an official site', async () => {
    const v = await verifyCandidate(fixtureCandidate({ websiteUrl: 'https://fixture-alpha.example' }), fakeNet());
    expect(v.list).toBe('excluded');
    expect(v.status).toBe('WEBSITE_EXISTS');
  });
  it('treats a Facebook / Instagram / Maps / directory URL as NOT a website', async () => {
    const v = await verifyCandidate(fixtureCandidate({ websiteUrl: 'https://www.facebook.com/fixture.alpha' }), fakeNet());
    expect(v.list).toBe('primary');
  });
  it('excludes when a probed domain resolves to a page matching the business', async () => {
    const net = fakeNet({ resolves: ['fixturealpha.com'], pages: { 'fixturealpha.com': '<h1>Fixture Studio Alpha</h1><p>Austin, Texas (512) 555-0142</p>' } });
    const v = await verifyCandidate(fixtureCandidate(), net);
    expect(v.list).toBe('excluded');
    expect(v.websiteUrl).toContain('fixturealpha.com');
  });
  it('ignores a resolving domain that belongs to someone else', async () => {
    const net = fakeNet({ resolves: ['fixturealpha.com'], pages: { 'fixturealpha.com': '<h1>Totally Different Plumbing</h1><p>Denver, Colorado</p>' } });
    const v = await verifyCandidate(fixtureCandidate(), net);
    expect(v.list).toBe('primary');
  });
  it('ignores parked / for-sale domains', async () => {
    const net = fakeNet({ resolves: ['fixturealpha.com'], pages: { 'fixturealpha.com': '<h1>Fixture Studio Alpha Austin</h1> This domain is for sale' } });
    expect((await verifyCandidate(fixtureCandidate(), net)).list).toBe('primary');
  });
  it('moves weakly evidenced candidates to uncertain instead of qualifying them', async () => {
    const oneSource = fixtureCandidate({ sources: [{ url: 'https://maps.google.com/?cid=1', title: 'Maps', kind: 'maps', supports: 'exists' }] });
    const v = await verifyCandidate(oneSource, fakeNet());
    expect(v.list).toBe('uncertain');
    expect(v.problems.join(' ')).toMatch(/two independent sources/);
  });
  it('requires a contact route', async () => {
    const v = await verifyCandidate(fixtureCandidate({ phone: 'Not publicly found', instagramUrl: 'Not publicly found' }), fakeNet());
    expect(v.list).toBe('uncertain');
  });
  it('rejects invalid phone numbers', async () => {
    const v = await verifyCandidate(fixtureCandidate({ phone: '12345' }), fakeNet());
    expect(v.list).toBe('uncertain');
  });
  it('never upgrades UNCERTAIN to qualified', async () => {
    const v = await verifyCandidate(fixtureCandidate({ websiteStatus: 'UNCERTAIN' }), fakeNet());
    expect(v.list).toBe('uncertain');
  });
});

describe('pageMatchesBusiness', () => {
  it('needs the name and a location', () => {
    expect(pageMatchesBusiness('<p>Fixture Studio Alpha — Austin</p>', { name: 'Fixture Studio Alpha', city: 'Austin', state: 'Texas', phone: 'Not publicly found' }).match).toBe(true);
    expect(pageMatchesBusiness('<p>Fixture Studio Alpha — Boise</p>', { name: 'Fixture Studio Alpha', city: 'Austin', state: 'Texas', phone: 'Not publicly found' }).match).toBe(false);
  });
});

describe('spot-check regressions (live run 1, Buffalo)', () => {
  it('treats "also listed as" / parenthetical / aka text as aliases, not part of the name', () => {
    expect(primaryName('Wehrle Diner (also listed as Wehrle Restaurant / Wehrle Family Restaurant)')).toBe('Wehrle Diner');
    expect(primaryName("Del's (Del Denby Tavern)")).toBe("Del's");
    expect(primaryName("Joe's Pizza aka Joes")).toBe("Joe's Pizza");
    expect(primaryName('Plain Name')).toBe('Plain Name');
    expect(normalizeName('Wehrle Diner (also listed as Wehrle Restaurant)')).toBe(normalizeName('Wehrle Diner'));
  });
  it('probes the bare name as well as the name with its category word', () => {
    const d = candidateDomains("Wallenwein's Hotel", 'East Aurora', 'NY');
    expect(d).toContain('wallenweins.com');
    expect(d).toContain('wallenweinshotel.com');
    expect(candidateDomains("Mandy's Cafe", 'West Seneca', 'NY')).toContain('mandys.com');
  });
  it('never builds a domain out of alias text', () => {
    const d = candidateDomains('Wehrle Diner (also listed as Wehrle Restaurant / Wehrle Family Restaurant)', 'Buffalo', 'NY');
    expect(d.some((x) => x.includes('also') || x.includes('listed'))).toBe(false);
    expect(d).toContain('wehrlediner.com');
  });
  it('excludes a lead whose bare-name domain is a real site for the business', async () => {
    const c = fixtureCandidate({ name: "Wallenwein's Hotel", city: 'East Aurora', state: 'New York', industry: 'Hospitality businesses', phone: '(716) 652-9801' });
    const net = fakeNet({ resolves: ['wallenweins.com'], pages: { 'wallenweins.com': "<h1>Wallenwein's Hotel</h1><p>641 Oakwood Ave, East Aurora, New York</p>" } });
    const v = await verifyCandidate(c, net);
    expect(v.list).toBe('excluded');
    expect(v.websiteUrl).toContain('wallenweins.com');
  });
  it('recognises a GoDaddy parking lander as parked, not as a website', async () => {
    const lander = '<!doctype html><html><head><script>window.LANDER_SYSTEM="PW"</script><script>window._trfd.push({ap:"parking"})</script><script defer src="https://img1.wsimg.com/parking-lander/static/js/main.js"></script></head><body><div id="root"></div>Wallenwein\'s Hotel East Aurora</body></html>';
    expect(pageMatchesBusiness(lander, { name: "Wallenwein's Hotel", city: 'East Aurora', state: 'New York', phone: '(716) 652-9801' }).match).toBe(false);
    const c = fixtureCandidate({ name: "Wallenwein's Hotel", city: 'East Aurora', state: 'New York', phone: '(716) 652-9801' });
    expect((await verifyCandidate(c, fakeNet({ resolves: ['wallenweins.com'], pages: { 'wallenweins.com': lander } }))).list).toBe('primary');
  });
  it('matches possessive and accented names however the page writes the apostrophe', () => {
    const c = { name: "Mandy's Cafe", city: 'West Seneca', state: 'New York', phone: 'Not publicly found' };
    expect(pageMatchesBusiness("<h1>Mandy's Cafe</h1><p>West Seneca, NY</p>", c).match).toBe(true);
    expect(pageMatchesBusiness('<h1>Mandy&#39;s Caf\u00e9</h1><p>West Seneca</p>', c).match).toBe(true);
    expect(pageMatchesBusiness('<h1>Mandy\u2019s Cafe</h1><p>West Seneca</p>', c).match).toBe(true);
    expect(pageMatchesBusiness("<h1>Jos\u00e9's Tacos</h1><p>Austin</p>", { name: "Jose's Tacos", city: 'Austin', state: 'Texas', phone: 'Not publicly found' }).match).toBe(true);
    // still not a match for a different business or a different place
    expect(pageMatchesBusiness("<h1>Mandy's Cafe</h1><p>Denver, Colorado</p>", c).match).toBe(false);
  });
});
