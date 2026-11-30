import dns from 'node:dns/promises';
import { candidateDomains, emailDomain, FREE_EMAIL_DOMAINS, hostOf, isPlatformUrl, normalizeCity, normalizeName, phoneDigits, stateCode } from './normalize.js';
import { isNotFound, type LeadCandidate } from './schema.js';

export type Check = { method: string; queryOrUrl: string; result: string; evidence: string | null };
export type SourceCheck = { url: string; status: number | null; note: string };
export type Verdict = {
  status: LeadCandidate['websiteStatus'];
  list: 'primary' | 'excluded' | 'uncertain';
  websiteUrl: string | null;
  checks: Check[];
  sourceChecks: SourceCheck[];
  problems: string[];
  notes: string[];
};

/** Network functions are injectable so tests run offline. */
export type Net = {
  resolve: (domain: string) => Promise<boolean>;
  fetchText: (url: string) => Promise<{ status: number; text: string; finalUrl: string } | null>;
};

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) NEXUS-LeadVerifier/1.0';

export const realNet: Net = {
  async resolve(domain) {
    try {
      const r = await Promise.race([dns.lookup(domain), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
      return !!r;
    } catch {
      return false;
    }
  },
  async fetchText(url) {
    try {
      const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(9000) });
      const reader = res.body?.getReader();
      let text = '';
      if (reader) {
        const dec = new TextDecoder();
        while (text.length < 250_000) {
          const { done, value } = await reader.read();
          if (done) break;
          text += dec.decode(value, { stream: true });
        }
        reader.cancel().catch(() => {});
      }
      return { status: res.status, text, finalUrl: res.url };
    } catch {
      return null;
    }
  },
};

const PARKED = /(domain (is )?for sale|buy this domain|this domain (name )?(is|may be) for sale|parked (free|domain)|hugedomains|sedo|dan\.com|afternic|godaddy\.com\/domainsearch|domain parking|parking-lander|wsimg\.com\/parking|ap:\s*["']parking["']|future home of|coming soon|this site can.t be reached|account suspended)/i;
const BLOCKING_HOSTS = ['instagram.com', 'facebook.com', 'linkedin.com', 'yelp.com', 'google.com', 'tiktok.com', 'x.com', 'twitter.com', 'nextdoor.com'];

function textOf(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    // Same folding as normalizeName(): "Wallenwein’s" / "Wallenwein&#39;s" must match the token "wallenweins",
    // and "José" must match "jose". Otherwise a real site never matches a possessive or accented name.
    .replace(/&#39;|&#x27;|&#8217;|&rsquo;|&apos;|['’]/g, '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Does this page belong to the business? Requires the distinctive name tokens AND a location or
 * phone match, so a same-name business in another city doesn't count.
 */
export function pageMatchesBusiness(html: string, c: Pick<LeadCandidate, 'name' | 'city' | 'state' | 'phone'>): { match: boolean; why: string } {
  if (PARKED.test(html.slice(0, 60000))) return { match: false, why: 'parked/for-sale or placeholder page' };
  const t = textOf(html);
  const tokens = normalizeName(c.name)
    .split(' ')
    .filter((w) => w.length > 2 && !['cafe', 'restaurant', 'dental', 'gym', 'fitness', 'design', 'interior', 'interiors', 'construction', 'architecture', 'architects', 'realty', 'salon', 'spa', 'auto'].includes(w));
  const nameHit = tokens.length ? tokens.every((w) => t.includes(w)) : t.includes(normalizeName(c.name));
  const city = normalizeCity(c.city);
  const digits = phoneDigits(c.phone);
  const locHit = (city && t.includes(city)) || (digits && t.replace(/\D/g, '').includes(digits)) || (!!c.state && t.includes(c.state.toLowerCase()));
  if (nameHit && locHit) return { match: true, why: `page contains the business name${digits && t.replace(/\D/g, '').includes(digits) ? ' and phone number' : ' and location'}` };
  return { match: false, why: nameHit ? 'name found but no matching location/phone' : 'business name not found on page' };
}

/**
 * Independent verification of a researcher's candidate. Never upgrades a lead to "no website";
 * it can only downgrade (exclude) or mark uncertain when evidence is missing or contradicts.
 */
export async function verifyCandidate(c: LeadCandidate, net: Net = realNet): Promise<Verdict> {
  const checks: Check[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  let status = c.websiteStatus;
  let websiteUrl: string | null = c.websiteUrl && !isNotFound(c.websiteUrl) ? c.websiteUrl : null;

  // 1. Contradictions inside the research itself
  if (websiteUrl && !isPlatformUrl(websiteUrl)) {
    status = 'WEBSITE_EXISTS';
    checks.push({ method: 'consistency', queryOrUrl: websiteUrl, result: 'website listed by research', evidence: 'Researcher recorded an official website URL' });
  }
  const official = c.sources.filter((s) => s.kind === 'official' && !isPlatformUrl(s.url));
  if (official.length && status !== 'WEBSITE_EXISTS') {
    status = 'WEBSITE_EXISTS';
    websiteUrl = official[0].url;
    checks.push({ method: 'consistency', queryOrUrl: official[0].url, result: 'source marked "official" is a non-platform domain', evidence: 'Treated as an official website' });
  }
  if (!isNotFound(c.contactPageUrl) && !isPlatformUrl(c.contactPageUrl)) {
    const h = hostOf(c.contactPageUrl);
    if (h) {
      status = 'WEBSITE_EXISTS';
      websiteUrl = websiteUrl ?? `https://${h}`;
      checks.push({ method: 'consistency', queryOrUrl: c.contactPageUrl, result: 'contact page on own domain', evidence: 'A contact page on a non-platform domain implies a website' });
    }
  }

  // 2. Domain probes: does a plausible own domain resolve to a site that matches this business?
  const domains = new Set(candidateDomains(c.name, c.city, stateCode(c.state)));
  const eDom = emailDomain(c.email);
  if (eDom && !FREE_EMAIL_DOMAINS.includes(eDom)) domains.add(eDom);
  if (status !== 'WEBSITE_EXISTS') {
    for (const d of domains) {
      const resolves = await net.resolve(d);
      if (!resolves) {
        checks.push({ method: 'domain_probe', queryOrUrl: d, result: 'does not resolve', evidence: null });
        continue;
      }
      const page = (await net.fetchText(`https://${d}`)) ?? (await net.fetchText(`http://${d}`));
      if (!page || page.status >= 400) {
        checks.push({ method: 'domain_probe', queryOrUrl: d, result: `resolves; no usable page (${page?.status ?? 'no response'})`, evidence: null });
        continue;
      }
      const m = pageMatchesBusiness(page.text, c);
      checks.push({ method: 'domain_probe', queryOrUrl: d, result: m.match ? 'ASSOCIATED WEBSITE FOUND' : `resolves; not this business (${m.why})`, evidence: page.finalUrl });
      if (m.match) {
        status = 'WEBSITE_EXISTS';
        websiteUrl = page.finalUrl;
        break;
      }
    }
  }
  if (eDom && !FREE_EMAIL_DOMAINS.includes(eDom) && status !== 'WEBSITE_EXISTS') notes.push(`Business email uses its own domain (${eDom}) but no matching website was found there.`);

  // 3. Source reachability (records what an automated check can see; platforms often block bots)
  const sourceChecks: SourceCheck[] = [];
  for (const s of c.sources.slice(0, 8)) {
    const h = hostOf(s.url) ?? '';
    if (BLOCKING_HOSTS.some((b) => h === b || h.endsWith(`.${b}`))) {
      sourceChecks.push({ url: s.url, status: null, note: 'platform blocks automated checks — verified by the researcher only' });
      continue;
    }
    const page = await net.fetchText(s.url);
    sourceChecks.push({ url: s.url, status: page?.status ?? null, note: !page ? 'unreachable' : page.status < 400 ? 'reachable' : page.status === 403 || page.status === 429 ? 'blocked to automated checks' : 'error page' });
  }
  const dead = sourceChecks.filter((x) => x.note === 'unreachable' || x.note === 'error page');
  if (sourceChecks.length && dead.length === sourceChecks.length) problems.push('None of the cited sources could be reached');

  // 4. Evidence requirements for the primary (no-website) list
  const distinctHosts = new Set(c.sources.map((s) => hostOf(s.url)).filter(Boolean));
  if (distinctHosts.size < 2) problems.push('Needs at least two independent sources');
  const searchChecks = c.websiteChecks.filter((w) => ['search', 'listing', 'maps', 'domain'].includes(w.method));
  if (searchChecks.length < 2) problems.push('Website verification needs at least two documented searches or listing checks');
  if (status === 'SOCIAL_MEDIA_ONLY' && isNotFound(c.instagramUrl) && isNotFound(c.facebookUrl) && isNotFound(c.linkedinUrl)) problems.push('Social-media-only but no social profile recorded');
  const hasContact = !isNotFound(c.phone) || !isNotFound(c.email) || !isNotFound(c.instagramUrl) || !isNotFound(c.facebookUrl);
  if (!hasContact) problems.push('No public contact route (phone, email or social profile)');
  if (!isNotFound(c.phone) && !phoneDigits(c.phone)) problems.push(`Phone "${c.phone}" is not a valid North American number`);
  if (!isNotFound(c.email) && !emailDomain(c.email)) problems.push(`Email "${c.email}" is not a valid address`);
  for (const k of ['instagramUrl', 'facebookUrl', 'linkedinUrl', 'googleMapsUrl'] as const) {
    if (!isNotFound(c[k]) && !/^https?:\/\//i.test(c[k])) problems.push(`${k} is not a URL`);
  }

  let list: Verdict['list'];
  if (status === 'WEBSITE_EXISTS') list = 'excluded';
  else if (status === 'UNCERTAIN' || problems.length) {
    list = 'uncertain';
    if (status !== 'UNCERTAIN') notes.push(`Kept out of the qualified list: ${problems.join('; ')}`);
    status = status === 'UNCERTAIN' ? status : status;
  } else list = 'primary';
  return { status, list, websiteUrl, checks, sourceChecks, problems, notes };
}
