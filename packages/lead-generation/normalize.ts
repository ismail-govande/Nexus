const SUFFIXES = /\b(llc|l\.l\.c|inc|incorporated|co|company|corp|corporation|ltd|pllc|pc|p\.c|dds|dmd|the|and|&|studio|studios|group)\b/g;

/**
 * The business's primary name without alias text a source may add: "Wehrle Diner (also listed as Wehrle
 * Restaurant)" → "Wehrle Diner"; "Joe's Pizza aka Joes" → "Joe's Pizza"; "A / B" → "A". The stored display
 * name is left as researched; this is only used to compare names and to guess domains.
 */
export function primaryName(name: string): string {
  const head = name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s(?:also listed as|also known as|aka|a\.k\.a\.?|dba|d\/b\/a|formerly|f\/k\/a)\s|\s\/\s/i)[0]
    .replace(/\s+/g, ' ')
    .trim();
  return head || name.trim();
}

/** Lowercase, strip accents/punctuation and legal suffixes. "The Bean & Leaf Café, LLC" → "bean leaf cafe" */
export function normalizeName(name: string): string {
  return primaryName(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCity(city: string | null | undefined): string {
  return (city ?? '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
}

/** Last 10 digits of a US-style phone number, or '' if it doesn't look like one. */
export function phoneDigits(phone: string | null | undefined): string {
  const d = (phone ?? '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) return d.slice(1);
  return d.length === 10 ? d : '';
}

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

/** Domains that are listings/platforms, never a business's own official website. */
export const PLATFORM_DOMAINS = [
  'instagram.com',
  'facebook.com',
  'fb.com',
  'm.facebook.com',
  'linkedin.com',
  'tiktok.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'pinterest.com',
  'threads.net',
  'linktr.ee',
  'linkin.bio',
  'beacons.ai',
  'yelp.com',
  'yellowpages.com',
  'bbb.org',
  'mapquest.com',
  'google.com',
  'goo.gl',
  'maps.app.goo.gl',
  'g.page',
  'business.site',
  'nextdoor.com',
  'manta.com',
  'chamberofcommerce.com',
  'angi.com',
  'houzz.com',
  'thumbtack.com',
  'homeadvisor.com',
  'porch.com',
  'buildzoom.com',
  'zillow.com',
  'realtor.com',
  'tripadvisor.com',
  'opentable.com',
  'doordash.com',
  'ubereats.com',
  'grubhub.com',
  'toasttab.com',
  'squareup.com',
  'square.site',
  'clover.com',
  'vagaro.com',
  'booksy.com',
  'styleseat.com',
  'mindbodyonline.com',
  'zocdoc.com',
  'healthgrades.com',
  'cars.com',
  'cargurus.com',
  'autotrader.com',
  'dealerrater.com',
  'allbiz.com',
  'bizapedia.com',
  'opencorporates.com',
  'superpages.com',
  'citysearch.com',
  'foursquare.com',
  'birdeye.com',
  'apple.com',
  'bing.com',
];

export function isPlatformUrl(url: string | null | undefined): boolean {
  const h = hostOf(url);
  if (!h) return false;
  return PLATFORM_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`)) || /\.gov$/.test(h);
}

export const FREE_EMAIL_DOMAINS = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'live.com', 'msn.com', 'att.net', 'comcast.net', 'sbcglobal.net', 'verizon.net', 'ymail.com', 'mail.com'];

export function emailDomain(email: string | null | undefined): string | null {
  const m = (email ?? '').trim().toLowerCase().match(/^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : null;
}

/** Category words that owners commonly leave out of their domain name. */
const GENERIC_NAME_WORDS = new Set(['restaurant', 'cafe', 'diner', 'bar', 'grill', 'tavern', 'lounge', 'pub', 'inn', 'hotel', 'motel', 'salon', 'spa', 'barbershop', 'bakery', 'kitchen', 'bistro', 'eatery', 'house']);

/** Plausible own-domain guesses for a business name (used by the verifier's domain probe). */
export function candidateDomains(name: string, city?: string | null, stateCode?: string | null): string[] {
  const base = normalizeName(name);
  const words = base.split(' ').filter(Boolean);
  if (!words.length) return [];
  const joined = words.join('');
  const dashed = words.join('-');
  const c = normalizeCity(city).replace(/ /g, '');
  const out = new Set<string>([`${joined}.com`, `${dashed}.com`, `${joined}.net`, `${joined}.co`]);
  // Owners often register the bare name without the category word: "Wallenwein's Hotel" → wallenweins.com
  const core = words.filter((w) => !GENERIC_NAME_WORDS.has(w));
  if (core.length && core.length < words.length) out.add(`${core.join('')}.com`);
  if (c) {
    out.add(`${joined}${c}.com`);
    out.add(`${dashed}-${c}.com`);
  }
  if (stateCode) out.add(`${joined}${stateCode.toLowerCase()}.com`);
  if (words.length > 2) out.add(`${words.slice(0, 2).join('')}.com`);
  return [...out].filter((d) => d.length <= 63 + 4).slice(0, 10);
}

export const US_STATE_CODES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC',
};
export function stateCode(state: string | null | undefined): string | null {
  const s = (state ?? '').trim();
  if (/^[A-Z]{2}$/.test(s)) return s;
  return US_STATE_CODES[s.toLowerCase()] ?? null;
}
