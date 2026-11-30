import { getDb, newId } from '../database/index.js';
import { nowIso } from '../config/index.js';
import { PRIORITY_INDUSTRIES } from './scoring.js';

/** USA-first target markets (state → cities). Rotated so research is spread across the country. */
export const US_MARKETS: Record<string, string[]> = {
  California: ['Los Angeles', 'San Diego', 'San Francisco', 'San Jose', 'Sacramento', 'Fresno', 'Long Beach', 'Oakland', 'Irvine', 'Santa Barbara'],
  Texas: ['Houston', 'Dallas', 'Austin', 'San Antonio', 'Fort Worth', 'El Paso', 'Plano'],
  Florida: ['Miami', 'Orlando', 'Tampa', 'Jacksonville', 'Fort Lauderdale', 'St. Petersburg', 'Naples'],
  'New York': ['New York City', 'Brooklyn', 'Buffalo', 'Rochester', 'Albany'],
  Arizona: ['Phoenix', 'Scottsdale', 'Tucson', 'Mesa', 'Tempe'],
  Illinois: ['Chicago', 'Naperville', 'Evanston'],
  Georgia: ['Atlanta', 'Savannah', 'Alpharetta'],
  'North Carolina': ['Charlotte', 'Raleigh', 'Durham', 'Asheville'],
  Colorado: ['Denver', 'Boulder', 'Colorado Springs'],
  Washington: ['Seattle', 'Bellevue', 'Spokane', 'Tacoma'],
  Nevada: ['Las Vegas', 'Henderson', 'Reno'],
  Tennessee: ['Nashville', 'Memphis', 'Knoxville'],
  Massachusetts: ['Boston', 'Cambridge', 'Worcester'],
  'New Jersey': ['Newark', 'Jersey City', 'Hoboken', 'Princeton'],
  Pennsylvania: ['Philadelphia', 'Pittsburgh'],
  Ohio: ['Columbus', 'Cleveland', 'Cincinnati'],
  Michigan: ['Detroit', 'Grand Rapids', 'Ann Arbor'],
  Oregon: ['Portland', 'Eugene', 'Bend'],
  Utah: ['Salt Lake City', 'Park City', 'Provo'],
  Virginia: ['Richmond', 'Virginia Beach', 'Arlington'],
  Minnesota: ['Minneapolis', 'Saint Paul'],
  Missouri: ['Kansas City', 'St. Louis'],
  Louisiana: ['New Orleans', 'Baton Rouge'],
  'South Carolina': ['Charleston', 'Greenville', 'Columbia'],
};

export const SECONDARY_MARKETS: Record<string, Record<string, string[]>> = {
  Canada: { Ontario: ['Toronto', 'Ottawa'], 'British Columbia': ['Vancouver'], Alberta: ['Calgary'] },
  'United Kingdom': { England: ['London', 'Manchester', 'Bristol'], Scotland: ['Edinburgh'] },
  Australia: { 'New South Wales': ['Sydney'], Victoria: ['Melbourne'], Queensland: ['Brisbane'] },
  'New Zealand': { Auckland: ['Auckland'], Wellington: ['Wellington'] },
};

export type Target = { country: string; state: string; city: string; industry: string };

type CovRow = { country: string; state: string; city: string; industry: string; times: number; last_researched_at: string | null };

/**
 * Picks `n` (city, industry) targets: least-researched first, never the same city twice in one run,
 * USA only unless `includeSecondary` (then roughly 1 in 6 targets is international).
 */
export function chooseTargets(n: number, opts: { country?: string; states?: string[]; cities?: string[]; industries?: string[]; includeSecondary?: boolean; avoidCities?: string[] } = {}): Target[] {
  const industries = opts.industries?.length ? opts.industries : PRIORITY_INDUSTRIES;
  const pool: Target[] = [];
  const add = (country: string, markets: Record<string, string[]>) => {
    for (const [state, cities] of Object.entries(markets)) {
      if (opts.states?.length && !opts.states.some((s) => s.toLowerCase() === state.toLowerCase())) continue;
      for (const city of cities) {
        if (opts.cities?.length && !opts.cities.some((c) => c.toLowerCase() === city.toLowerCase())) continue;
        for (const industry of industries) pool.push({ country, state, city, industry });
      }
    }
  };
  const country = opts.country ?? 'United States';
  if (country === 'United States') add('United States', US_MARKETS);
  else if (SECONDARY_MARKETS[country]) add(country, SECONDARY_MARKETS[country]);
  // Custom city/state outside the built-in list
  if (!pool.length && opts.cities?.length) for (const city of opts.cities) for (const industry of industries) pool.push({ country, state: opts.states?.[0] ?? '', city, industry });
  if (opts.includeSecondary && country === 'United States') for (const [c, m] of Object.entries(SECONDARY_MARKETS)) add(c, m);

  const cov = new Map((getDb().prepare('SELECT * FROM geo_coverage').all() as CovRow[]).map((r) => [`${r.country}|${r.state}|${r.city}|${r.industry}`, r]));
  const cityTimes = new Map<string, number>();
  for (const r of cov.values()) cityTimes.set(r.city, (cityTimes.get(r.city) ?? 0) + r.times);
  const scored = pool.map((t) => {
    const r = cov.get(`${t.country}|${t.state}|${t.city}|${t.industry}`);
    const last = r?.last_researched_at ? new Date(r.last_researched_at).getTime() : 0;
    const intl = t.country !== 'United States' ? 1 : 0;
    // fewer visits first, then older visits, then cities researched less overall, small random tiebreak
    return { t, key: (r?.times ?? 0) * 1e13 + last + (cityTimes.get(t.city) ?? 0) * 1e9 + intl * 5e12 + Math.random() * 1e8 };
  });
  scored.sort((a, b) => a.key - b.key);
  const out: Target[] = [];
  const usedCities = new Set(opts.avoidCities ?? []);
  const usedIndustries = new Map<string, number>();
  for (const { t } of scored) {
    if (out.length >= n) break;
    if (usedCities.has(t.city)) continue;
    if ((usedIndustries.get(t.industry) ?? 0) >= Math.ceil(n / 3) && !opts.industries?.length) continue;
    out.push(t);
    usedCities.add(t.city);
    usedIndustries.set(t.industry, (usedIndustries.get(t.industry) ?? 0) + 1);
  }
  return out;
}

export function recordCoverage(t: Target, qualifiedFound: number): void {
  getDb()
    .prepare(
      `INSERT INTO geo_coverage (id, country, state, city, industry, times, qualified_found, last_researched_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(country, state, city, industry) DO UPDATE SET times = times + 1, qualified_found = qualified_found + excluded.qualified_found, last_researched_at = excluded.last_researched_at`,
    )
    .run(newId('cov'), t.country, t.state, t.city, t.industry, qualifiedFound, nowIso());
}

export function coverageSummary() {
  const db = getDb();
  return {
    states: db.prepare('SELECT country, state, SUM(times) times, SUM(qualified_found) qualified, MAX(last_researched_at) last FROM geo_coverage GROUP BY country, state ORDER BY times DESC').all(),
    cities: db.prepare('SELECT country, state, city, SUM(times) times, SUM(qualified_found) qualified, MAX(last_researched_at) last FROM geo_coverage GROUP BY country, state, city ORDER BY last DESC LIMIT 100').all(),
    industries: db.prepare('SELECT industry, SUM(times) times, SUM(qualified_found) qualified FROM geo_coverage GROUP BY industry ORDER BY times DESC').all(),
  };
}
