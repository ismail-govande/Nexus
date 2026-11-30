/**
 * Google Places API (New) — official, permitted business discovery. Optional: only used when
 * GOOGLE_PLACES_API_KEY is set. https://developers.google.com/maps/documentation/places/web-service/text-search
 */
export type PlaceResult = {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  websiteUri: string | null;
  googleMapsUri: string | null;
  businessStatus: string | null;
  types: string[];
};

const FIELDS = ['places.id', 'places.displayName', 'places.formattedAddress', 'places.nationalPhoneNumber', 'places.websiteUri', 'places.googleMapsUri', 'places.businessStatus', 'places.types'].join(',');

export function placesConfigured(): boolean {
  return !!process.env.GOOGLE_PLACES_API_KEY?.trim();
}

export async function searchPlaces(textQuery: string, maxResults = 20): Promise<PlaceResult[]> {
  const key = process.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!key) throw new Error('GOOGLE_PLACES_API_KEY is not set');
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify({ textQuery, pageSize: Math.min(maxResults, 20) }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Google Places ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { places?: { id: string; displayName?: { text?: string }; formattedAddress?: string; nationalPhoneNumber?: string; websiteUri?: string; googleMapsUri?: string; businessStatus?: string; types?: string[] }[] };
  return (body.places ?? []).map((p) => ({
    id: p.id,
    name: p.displayName?.text ?? '',
    address: p.formattedAddress ?? null,
    phone: p.nationalPhoneNumber ?? null,
    websiteUri: p.websiteUri ?? null,
    googleMapsUri: p.googleMapsUri ?? null,
    businessStatus: p.businessStatus ?? null,
    types: p.types ?? [],
  }));
}
