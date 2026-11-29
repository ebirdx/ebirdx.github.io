// eBird API access and search logic, ported from django_interface/ebird_large_radius/services.py.
// Runs in the browser (and in Node for tests): no DOM access here.

import { normalizeName } from './species-search.js';

export const EBIRD_BASE_URL = 'https://api.ebird.org/v2';
export const MAX_DISC_KM = 50;
export const HOTSPOT_CACHE_TTL_MS = 30 * 60 * 1000;
export const TAXONOMY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const SPECIES_CODE_RE = /^[a-z]{2,6}\d{0,2}$/i;
const SPECIES_CODE_SPUH_RE = /^[xy]\d{5}$/i;

export class EbirdError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'EbirdError';
    this.status = status;
  }
}

// ── Geometry ──

/** Centers of overlapping discs (each at most maxDiscRadiusKm) that cover the search circle. */
export function coverCircleWithDiscs(centerLat, centerLng, radiusKm, maxDiscRadiusKm) {
  if (radiusKm <= maxDiscRadiusKm) {
    return [[centerLat, centerLng]];
  }

  const kmPerDegLat = 111.0;
  let kmPerDegLng = 111.0 * Math.cos((centerLat * Math.PI) / 180);
  if (kmPerDegLng <= 0) kmPerDegLng = 0.0001;

  // Hex-like spacing, a bit less than the disc radius so neighbours overlap.
  const stepKm = maxDiscRadiusKm * 0.8;
  const stepLatDeg = stepKm / kmPerDegLat;
  const stepLngDeg = stepKm / kmPerDegLng;
  const maxOffsetLatDeg = radiusKm / kmPerDegLat;
  const maxOffsetLngDeg = radiusKm / kmPerDegLng;

  const points = [];
  for (let lat = -maxOffsetLatDeg; lat <= maxOffsetLatDeg; lat += stepLatDeg) {
    const row = Math.trunc((lat + maxOffsetLatDeg) / stepLatDeg);
    const rowLngOffset = row % 2 === 0 ? 0 : stepLngDeg / 2;
    for (let lng = -maxOffsetLngDeg; lng <= maxOffsetLngDeg; lng += stepLngDeg) {
      const distanceKm = Math.hypot(lat * kmPerDegLat, lng * kmPerDegLng);
      if (distanceKm <= radiusKm + 1.0) {
        points.push([centerLat + lat, centerLng + lng + rowLngOffset]);
      }
    }
  }

  const unique = new Map();
  for (const [plat, plng] of points) {
    unique.set(`${Math.round(plat * 10000)}:${Math.round(plng * 10000)}`, [plat, plng]);
  }
  return [...unique.values()];
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371.0 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Adds observations to `combined`, keeping the most recent one per key. */
export function mergeKeepingLatest(combined, observations, keyFor) {
  for (const obs of observations) {
    const key = keyFor(obs);
    const existing = combined.get(key);
    if (!existing || (obs.obsDt || '') > (existing.obsDt || '')) {
      combined.set(key, obs);
    }
  }
}

// Large searches are split into overlapping areas; the progress panel shows "Area 3 of 12".
const AREA_PROGRESS_NAME = 'Searching the area…';

function boolParam(value) {
  return value ? 'true' : 'false';
}

// ── HTTP client ──

function describeHttpError(status) {
  if (status === 401 || status === 403) {
    return "eBird didn't accept your API key. Check it and try again.";
  }
  if (status === 429) return 'eBird is busy right now. Wait a minute and try again.';
  if (status >= 500) return `eBird is having trouble right now (error ${status}). Try again in a few minutes.`;
  if (status === 400 || status === 404) {
    return `eBird couldn't run this search (error ${status}). Check the bird and the location, then try again.`;
  }
  return `eBird couldn't run this search (error ${status}). Try again.`;
}

function abortError() {
  return new DOMException('Search cancelled', 'AbortError');
}

/** AbortSignal.any with a fallback for browsers that lack it (Safari before 17.4). */
function anySignal(signals) {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

export function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A small eBird API client. Retries HTTP 429 a few times, honouring Retry-After,
 * and reports each wait through onProgress so the page can show it.
 */
export function createClient({
  apiKey,
  fetchImpl = (...args) => fetch(...args),
  signal,
  onProgress,
  sleep = defaultSleep,
  maxRetries = 3,
}) {
  async function get(path, params = {}, { timeoutMs = 30000 } = {}) {
    const url = new URL(EBIRD_BASE_URL + path);
    for (const [name, value] of Object.entries(params)) {
      if (value !== null && value !== undefined && value !== '') {
        url.searchParams.set(name, String(value));
      }
    }

    for (let attempt = 0; ; attempt += 1) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? anySignal([signal, timeoutSignal]) : timeoutSignal;
      let response;
      try {
        response = await fetchImpl(url.toString(), {
          headers: apiKey ? { 'x-ebirdapitoken': apiKey } : {},
          signal: requestSignal,
        });
      } catch (error) {
        if (signal?.aborted) throw abortError();
        if (timeoutSignal.aborted) {
          throw new EbirdError("eBird didn't respond in time. Try again, or use a smaller search radius.");
        }
        throw new EbirdError("Couldn't reach eBird. Check your internet connection and try again.");
      }

      if (response.status === 429 && attempt < maxRetries) {
        const retryAfter = Number(response.headers?.get?.('retry-after'));
        const waitSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 5 * 2 ** attempt;
        onProgress?.({
          type: 'rate-limited',
          waitSeconds,
          attempt: attempt + 1,
          maxAttempts: maxRetries,
        });
        await sleep(waitSeconds * 1000, signal);
        continue;
      }

      if (!response.ok) {
        throw new EbirdError(describeHttpError(response.status), response.status);
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new EbirdError('eBird sent an unexpected reply. Try again.');
      }
      return data;
    }
  }

  return { get };
}

// ── Searches ──

function requirePositiveRadius(radiusKm) {
  if (!(radiusKm > 0)) throw new EbirdError('Radius must be positive.');
}

/** Recent observations of all species across a radius larger than eBird's 50 km limit. */
export async function searchRecentObservations(
  client,
  { lat, lng, radiusKm, back, onlyHotspots, maxDiscKm = MAX_DISC_KM },
  onProgress,
) {
  requirePositiveRadius(radiusKm);
  onProgress?.({ type: 'discovering', name: 'Getting ready…', current: 0, total: 0 });

  const centers = coverCircleWithDiscs(lat, lng, radiusKm, maxDiscKm);
  const combined = new Map();
  for (const [index, [tileLat, tileLng]] of centers.entries()) {
    onProgress?.({ type: 'progress', name: AREA_PROGRESS_NAME, current: index + 1, total: centers.length });
    const observations = await client.get('/data/obs/geo/recent', {
      lat: tileLat,
      lng: tileLng,
      dist: Math.min(radiusKm, maxDiscKm),
      back,
      hotspot: boolParam(onlyHotspots),
    });
    mergeKeepingLatest(combined, observations, (obs) => `${obs.speciesCode || obs.sciName || ''}:${obs.subId || ''}`);
  }
  return [...combined.values()];
}

/** Recent observations of one species across a large radius. */
export async function searchRecentSpeciesObservations(
  client,
  { speciesCode, lat, lng, radiusKm, back, onlyHotspots, maxDiscKm = MAX_DISC_KM },
  onProgress,
) {
  requirePositiveRadius(radiusKm);
  const code = speciesCode.trim();
  onProgress?.({ type: 'discovering', name: 'Getting ready…', current: 0, total: 0 });

  const centers = coverCircleWithDiscs(lat, lng, radiusKm, maxDiscKm);
  const combined = new Map();
  for (const [index, [tileLat, tileLng]] of centers.entries()) {
    onProgress?.({ type: 'progress', name: AREA_PROGRESS_NAME, current: index + 1, total: centers.length });
    const observations = await client.get(`/data/obs/geo/recent/${encodeURIComponent(code)}`, {
      lat: tileLat,
      lng: tileLng,
      dist: Math.min(radiusKm, maxDiscKm),
      back,
      hotspot: boolParam(onlyHotspots),
    });
    mergeKeepingLatest(combined, observations, (obs) => `${code}:${obs.subId || ''}`);
  }
  return [...combined.values()];
}

function withDistance(observations, lat, lng) {
  return observations.map((obs) => {
    const obsLat = Number(obs.lat);
    const obsLng = Number(obs.lng);
    const distanceKm =
      obs.lat == null || obs.lng == null || !Number.isFinite(obsLat) || !Number.isFinite(obsLng)
        ? null
        : haversineKm(lat, lng, obsLat, obsLng);
    return { ...obs, distanceKm };
  });
}

/** Nearest recent observations of one species; tiles the search when the distance exceeds 50 km. */
export async function searchNearestSpecies(
  client,
  {
    speciesCode,
    lat,
    lng,
    back,
    onlyHotspots,
    includeProvisional,
    maxResults,
    speciesLocale,
    distanceKm,
    maxDiscKm = MAX_DISC_KM,
  },
  onProgress,
) {
  const code = speciesCode.trim();
  const path = `/data/nearest/geo/recent/${encodeURIComponent(code)}`;
  const params = {
    hotspot: boolParam(onlyHotspots),
    includeProvisional: boolParam(includeProvisional),
    sppLocale: speciesLocale || undefined,
    back,
  };

  if (distanceKm != null && distanceKm > maxDiscKm) {
    onProgress?.({ type: 'discovering', name: 'Getting ready…', current: 0, total: 0 });
    const centers = coverCircleWithDiscs(lat, lng, distanceKm, maxDiscKm);
    const combined = new Map();
    for (const [index, [tileLat, tileLng]] of centers.entries()) {
      onProgress?.({ type: 'progress', name: AREA_PROGRESS_NAME, current: index + 1, total: centers.length });
      const observations = await client.get(path, {
        ...params,
        lat: tileLat,
        lng: tileLng,
        dist: Math.min(distanceKm, maxDiscKm),
      });
      mergeKeepingLatest(combined, observations, (obs) => `${code}:${obs.subId || obs.locId || ''}`);
    }
    let results = withDistance([...combined.values()], lat, lng);
    results.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    if (maxResults > 0) results = results.slice(0, maxResults);
    return results;
  }

  onProgress?.({ type: 'progress', name: AREA_PROGRESS_NAME, current: 1, total: 1 });
  const observations = await client.get(path, {
    ...params,
    lat,
    lng,
    dist: distanceKm != null && distanceKm > 0 ? distanceKm : undefined,
    maxResults: maxResults ?? undefined,
  });
  return withDistance(observations, lat, lng);
}

/** Simple TTL cache over any get/set store (sessionStorage wrapper in the browser, a Map in tests). */
export function createTtlCache(store, ttlMs, now = () => Date.now()) {
  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (now() - entry.savedAt > ttlMs) {
        store.delete?.(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      store.set(key, { savedAt: now(), value });
    },
  };
}

function summarizeHotspot(hotspot, observations) {
  const species = new Map();
  for (const obs of observations) {
    const code = String(obs.speciesCode || obs.sciName || '').trim();
    if (!code) continue;
    if (!species.has(code)) {
      species.set(code, { code, comName: obs.comName || '', sciName: obs.sciName || '', maxCount: -1 });
    }
    const count = Number.parseInt(obs.howMany, 10);
    if (Number.isFinite(count) && count > species.get(code).maxCount) {
      species.get(code).maxCount = count;
    }
  }
  let individualsCount = 0;
  for (const detail of species.values()) {
    if (detail.maxCount > 0) individualsCount += detail.maxCount;
  }
  return {
    locId: String(hotspot.locId).trim(),
    locName: hotspot.locName || '',
    lat: Number(hotspot.lat),
    lng: Number(hotspot.lng),
    speciesCodes: [...species.keys()],
    species: [...species.values()],
    individualsCount,
  };
}

/**
 * Finds hotspots in the circle, then fetches recent observations for each one and
 * counts species. Hotspot lists are cached for 30 minutes.
 */
export async function hotspotSpeciesSummary(
  client,
  { lat, lng, radiusKm, back, includeProvisional = true, maxHotspots = 50, maxDiscKm = MAX_DISC_KM, cache },
  onProgress,
) {
  requirePositiveRadius(radiusKm);
  if (!(back > 0)) throw new EbirdError('Look back must be positive.');

  onProgress?.({ type: 'discovering', name: 'Finding hotspots…', current: 0, total: 0 });
  const centers = coverCircleWithDiscs(lat, lng, radiusKm, maxDiscKm);
  const hotspotsById = new Map();
  for (const [index, [tileLat, tileLng]] of centers.entries()) {
    if (centers.length > 1) {
      onProgress?.({
        type: 'discovering',
        name: `Finding hotspots (${index + 1} of ${centers.length})…`,
        current: 0,
        total: 0,
      });
    }
    const hotspots = await client.get('/ref/hotspot/geo', {
      lat: tileLat,
      lng: tileLng,
      dist: Math.min(radiusKm, maxDiscKm),
      back,
      fmt: 'json',
    });
    for (const hotspot of hotspots) {
      const locId = String(hotspot.locId || '').trim();
      if (locId && !hotspotsById.has(locId)) hotspotsById.set(locId, hotspot);
    }
  }

  const candidates = [...hotspotsById.values()];
  const selected = maxHotspots > 0 ? candidates.slice(0, maxHotspots) : candidates;
  const summaries = [];
  for (const [index, hotspot] of selected.entries()) {
    const locId = String(hotspot.locId).trim();
    onProgress?.({
      type: 'progress',
      name: String(hotspot.locName || locId).trim(),
      current: index + 1,
      total: selected.length,
    });
    const cacheKey = `hotspot:${locId}:${back}:${includeProvisional ? 1 : 0}`;
    let observations = cache?.get(cacheKey);
    if (!observations) {
      observations = await client.get(`/data/obs/${encodeURIComponent(locId)}/recent`, {
        back,
        includeProvisional: includeProvisional ? 'true' : undefined,
      });
      cache?.set(cacheKey, observations);
    }
    if (!Number.isFinite(Number(hotspot.lat)) || !Number.isFinite(Number(hotspot.lng))) continue;
    summaries.push(summarizeHotspot(hotspot, observations));
  }

  return { summaries, fetchedHotspotCount: summaries.length, candidateHotspotCount: candidates.length };
}

/** Hotspots (from the full summary) where the given species was reported. */
export async function speciesHotspotSummary(client, options, onProgress) {
  const code = options.speciesCode.trim().toLowerCase();
  const { summaries, fetchedHotspotCount } = await hotspotSpeciesSummary(client, options, onProgress);
  const matches = [];
  for (const item of summaries) {
    const match = item.species.find((sp) => String(sp.code).trim().toLowerCase() === code);
    if (!match) continue;
    matches.push({
      locId: item.locId,
      locName: item.locName,
      lat: item.lat,
      lng: item.lng,
      species: [match],
      speciesCodes: [match.code],
    });
  }
  return { summaries: matches, fetchedHotspotCount };
}

// ── Species name lookup ──


export function looksLikeSpeciesCode(value) {
  return SPECIES_CODE_RE.test(value) || SPECIES_CODE_SPUH_RE.test(value);
}

/** The eBird species list (codes and names only), cached for a day. No API key is needed. */
export async function fetchTaxonomy(client, cache) {
  const cached = cache?.get('taxonomy:species:en');
  if (cached) return cached;
  const rows = await client.get(
    '/ref/taxonomy/ebird',
    { fmt: 'json', cat: 'species', locale: 'en' },
    { timeoutMs: 120000 },
  );
  const trimmed = rows.map((row) => ({
    speciesCode: row.speciesCode,
    comName: row.comName,
    sciName: row.sciName,
    // Four-letter banding codes birders type, like "HOFI" for House Finch (North American birds only).
    ...(row.bandingCodes?.length ? { bandingCodes: row.bandingCodes } : {}),
  }));
  cache?.set('taxonomy:species:en', trimmed);
  return trimmed;
}

/** Resolves an eBird code, banding code, common name or scientific name to { speciesCode, comName, sciName }. */
export async function resolveSpeciesCode(client, query, cache) {
  const raw = String(query || '').trim();
  if (!raw) throw new EbirdError('Enter the name of a bird.');

  let taxonomy;
  try {
    taxonomy = await fetchTaxonomy(client, cache);
  } catch (error) {
    // Without the species list, a code-like entry can still be searched as-is.
    if (looksLikeSpeciesCode(raw)) return { speciesCode: raw.toLowerCase(), comName: '', sciName: '' };
    throw error;
  }

  const lower = raw.toLowerCase();
  const byCode = taxonomy.find(
    (row) =>
      String(row.speciesCode || '').toLowerCase() === lower ||
      (row.bandingCodes || []).some((code) => code.toLowerCase() === lower),
  );
  const needle = normalizeName(raw);
  const matches = byCode
    ? [byCode]
    : taxonomy.filter((row) => normalizeName(row.comName) === needle || normalizeName(row.sciName) === needle);

  if (matches.length === 1) {
    const [row] = matches;
    return {
      speciesCode: String(row.speciesCode || '').trim().toLowerCase(),
      comName: row.comName || '',
      sciName: row.sciName || '',
    };
  }
  if (matches.length > 1) {
    const options = matches
      .slice(0, 8)
      .map((row) => `${row.comName} (${row.sciName})`)
      .join(', ');
    const suffix = matches.length > 8 ? `, and ${matches.length - 8} more` : '';
    throw new EbirdError(
      `"${raw}" matches more than one bird: ${options}${suffix}. Type the full name, or the scientific name.`,
    );
  }
  if (looksLikeSpeciesCode(raw)) return { speciesCode: lower, comName: '', sciName: '' };
  throw new EbirdError(
    `Couldn't find a bird called "${raw}". Check the spelling, or try the scientific name.`,
  );
}

/** Codes of species reported within 50 km of a point in the last 30 days (one request). */
export async function fetchNearbySpeciesCodes(client, lat, lng) {
  const observations = await client.get('/data/obs/geo/recent', { lat, lng, dist: 50, back: 30 });
  return new Set(observations.map((obs) => obs.speciesCode).filter(Boolean));
}
