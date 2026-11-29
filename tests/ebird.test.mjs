import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  coverCircleWithDiscs,
  createClient,
  createTtlCache,
  EbirdError,
  fetchNearbySpeciesCodes,
  haversineKm,
  hotspotSpeciesSummary,
  resolveSpeciesCode,
  searchNearestSpecies,
  searchRecentObservations,
  speciesHotspotSummary,
} from '../assets/js/ebird.js';

// A fake fetch that answers by URL path and records every request.
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, params: Object.fromEntries(parsed.searchParams), headers: init.headers });
    const route = routes(parsed);
    const status = route.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => route.headers?.[name.toLowerCase()] ?? null },
      json: async () => route.body,
      text: async () => JSON.stringify(route.body ?? ''),
    };
  };
  return { fetchImpl, calls };
}

const noSleep = async () => {};

test('a radius within 50 km is one request at the center', () => {
  assert.deepEqual(coverCircleWithDiscs(40, -74, 30, 50), [[40, -74]]);
});

test('large radii are covered by tiles that all lie near the circle', () => {
  const centers = coverCircleWithDiscs(40, -74, 150, 50);
  assert.ok(centers.length > 4, `expected several tiles, got ${centers.length}`);
  for (const [lat, lng] of centers) {
    assert.ok(haversineKm(40, -74, lat, lng) <= 150 + 50, 'tile center too far from search center');
  }
  // Every point of the circle's edge is within 50 km of some tile center.
  for (let deg = 0; deg < 360; deg += 15) {
    const rad = (deg * Math.PI) / 180;
    const lat = 40 + (149 / 111) * Math.cos(rad);
    const lng = -74 + (149 / (111 * Math.cos((40 * Math.PI) / 180))) * Math.sin(rad);
    const nearest = Math.min(...centers.map(([clat, clng]) => haversineKm(lat, lng, clat, clng)));
    assert.ok(nearest <= 50, `edge point at ${deg}° is ${nearest.toFixed(1)} km from the closest tile`);
  }
});

test('haversine distance matches a known value', () => {
  // New York to London is about 5570 km.
  assert.ok(Math.abs(haversineKm(40.7128, -74.006, 51.5074, -0.1278) - 5570) < 15);
});

test('tiled observations are merged, keeping the latest per species and checklist', async () => {
  let tile = 0;
  const { fetchImpl, calls } = fakeFetch(() => {
    tile += 1;
    return {
      body: [
        { speciesCode: 'amerob', subId: 'S1', obsDt: tile === 1 ? '2026-11-01 08:00' : '2026-11-02 08:00', lat: 40, lng: -74 },
        { speciesCode: `sp${tile}`, subId: 'S9', obsDt: '2026-11-01', lat: 40, lng: -74 },
      ],
    };
  });
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  const events = [];
  const result = await searchRecentObservations(
    client,
    { lat: 40, lng: -74, radiusKm: 120, back: 7, onlyHotspots: true },
    (event) => events.push(event),
  );

  assert.ok(calls.length > 1);
  assert.equal(calls[0].path, '/v2/data/obs/geo/recent');
  assert.equal(calls[0].params.dist, '50');
  assert.equal(calls[0].params.back, '7');
  assert.equal(calls[0].params.hotspot, 'true');
  assert.equal(calls[0].headers['x-ebirdapitoken'], 'k');

  const robins = result.filter((obs) => obs.speciesCode === 'amerob');
  assert.equal(robins.length, 1);
  assert.equal(robins[0].obsDt, '2026-11-02 08:00');
  assert.equal(result.length, calls.length + 1);

  const progress = events.filter((e) => e.type === 'progress');
  assert.equal(progress.length, calls.length);
  assert.equal(progress.at(-1).current, calls.length);
  assert.equal(progress.at(-1).total, calls.length);
});

test('HTTP 429 is retried after the Retry-After wait', async () => {
  let attempts = 0;
  const { fetchImpl } = fakeFetch(() => {
    attempts += 1;
    return attempts === 1 ? { status: 429, headers: { 'retry-after': '2' }, body: '' } : { body: [] };
  });
  const waits = [];
  const events = [];
  const client = createClient({
    apiKey: 'k',
    fetchImpl,
    sleep: async (ms) => waits.push(ms),
    onProgress: (event) => events.push(event),
  });
  assert.deepEqual(await client.get('/data/obs/geo/recent', { lat: 1, lng: 2 }), []);
  assert.deepEqual(waits, [2000]);
  assert.equal(events[0].type, 'rate-limited');
  assert.equal(events[0].attempt, 1);
});

test('a rejected key becomes a clear error', async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 403, body: 'Forbidden' }));
  const client = createClient({ apiKey: 'bad', fetchImpl, sleep: noSleep });
  await assert.rejects(client.get('/data/obs/geo/recent'), (error) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.status, 403);
    assert.match(error.message, /didn't accept your API key/);
    assert.ok(!error.message.includes('Forbidden'), 'raw server text is not shown');
    return true;
  });
});

test('hotspot summary counts species and keeps the max count per species', async () => {
  const { fetchImpl, calls } = fakeFetch((url) => {
    if (url.pathname.endsWith('/ref/hotspot/geo')) {
      return {
        body: [
          { locId: 'L1', locName: 'Pond', lat: 40.1, lng: -74.1 },
          { locId: 'L2', locName: 'Woods', lat: 40.2, lng: -74.2 },
        ],
      };
    }
    if (url.pathname.includes('/L1/')) {
      return {
        body: [
          { speciesCode: 'mallar3', comName: 'Mallard', howMany: 3 },
          { speciesCode: 'mallar3', comName: 'Mallard', howMany: 7 },
          { speciesCode: 'cangoo', comName: 'Canada Goose' },
        ],
      };
    }
    return { body: [{ speciesCode: 'amerob', comName: 'American Robin', howMany: 2 }] };
  });
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  const { summaries, fetchedHotspotCount } = await hotspotSpeciesSummary(client, {
    lat: 40,
    lng: -74,
    radiusKm: 20,
    back: 14,
    includeProvisional: true,
    maxHotspots: 50,
  });

  assert.equal(fetchedHotspotCount, 2);
  const pond = summaries.find((s) => s.locId === 'L1');
  assert.deepEqual(pond.speciesCodes.sort(), ['cangoo', 'mallar3']);
  assert.equal(pond.species.find((sp) => sp.code === 'mallar3').maxCount, 7);
  assert.equal(pond.species.find((sp) => sp.code === 'cangoo').maxCount, -1);
  assert.equal(pond.individualsCount, 7);

  const geoCall = calls.find((c) => c.path.endsWith('/ref/hotspot/geo'));
  assert.equal(geoCall.params.back, '14');
  const recentCall = calls.find((c) => c.path.endsWith('/L1/recent'));
  assert.equal(recentCall.params.includeProvisional, 'true');
});

test('max hotspots limits how many hotspots are checked', async () => {
  const { fetchImpl, calls } = fakeFetch((url) =>
    url.pathname.endsWith('/ref/hotspot/geo')
      ? { body: Array.from({ length: 5 }, (_, i) => ({ locId: `L${i}`, locName: `H${i}`, lat: 1, lng: 1 })) }
      : { body: [] },
  );
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  await hotspotSpeciesSummary(client, { lat: 1, lng: 1, radiusKm: 10, back: 7, maxHotspots: 2 });
  assert.equal(calls.filter((c) => c.path.endsWith('/recent')).length, 2);
});

test('the hotspot cache is used for repeated searches', async () => {
  const { fetchImpl, calls } = fakeFetch((url) =>
    url.pathname.endsWith('/ref/hotspot/geo')
      ? { body: [{ locId: 'L1', locName: 'Pond', lat: 1, lng: 1 }] }
      : { body: [{ speciesCode: 'mallar3' }] },
  );
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  const cache = createTtlCache(new Map(), 60_000);
  const options = { lat: 1, lng: 1, radiusKm: 10, back: 7, cache };
  await hotspotSpeciesSummary(client, options);
  await hotspotSpeciesSummary(client, options);
  assert.equal(calls.filter((c) => c.path.endsWith('/L1/recent')).length, 1);
});

test('cache entries expire after the TTL', () => {
  let now = 0;
  const cache = createTtlCache(new Map(), 1000, () => now);
  cache.set('a', 1);
  now = 999;
  assert.equal(cache.get('a'), 1);
  now = 1001;
  assert.equal(cache.get('a'), undefined);
});

test('species hotspots keep only hotspots that reported the species', async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.pathname.endsWith('/ref/hotspot/geo')) {
      return { body: [{ locId: 'L1', lat: 1, lng: 1 }, { locId: 'L2', lat: 2, lng: 2 }] };
    }
    return url.pathname.includes('/L1/')
      ? { body: [{ speciesCode: 'HOUFIN', howMany: 4 }, { speciesCode: 'amerob' }] }
      : { body: [{ speciesCode: 'amerob' }] };
  });
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  const { summaries, fetchedHotspotCount } = await speciesHotspotSummary(client, {
    speciesCode: 'houfin',
    lat: 1,
    lng: 1,
    radiusKm: 10,
    back: 7,
  });
  assert.equal(fetchedHotspotCount, 2);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].locId, 'L1');
  assert.equal(summaries[0].species[0].maxCount, 4);
});

test('nearest species over 50 km is tiled, sorted by distance and capped', async () => {
  const { fetchImpl, calls } = fakeFetch((url) => ({
    body: [
      { subId: `far-${url.searchParams.get('lat')}`, lat: 41.5, lng: -74, obsDt: '2026-11-01' },
      { subId: 'near', lat: 40.01, lng: -74, obsDt: '2026-11-01' },
    ],
  }));
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  const results = await searchNearestSpecies(client, {
    speciesCode: 'houfin',
    lat: 40,
    lng: -74,
    distanceKm: 150,
    maxResults: 2,
    onlyHotspots: false,
    includeProvisional: false,
  });
  assert.ok(calls.length > 1);
  assert.equal(calls[0].path, '/v2/data/nearest/geo/recent/houfin');
  assert.equal(calls[0].params.dist, '50');
  assert.equal(results.length, 2);
  assert.equal(results[0].subId, 'near');
  assert.ok(results[0].distanceKm < results[1].distanceKm);
});

test('nearest species within 50 km is a single request with dist and maxResults', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: [{ subId: 'S1', lat: 40.1, lng: -74 }] }));
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  const results = await searchNearestSpecies(client, {
    speciesCode: 'houfin',
    lat: 40,
    lng: -74,
    distanceKm: 25,
    maxResults: 10,
    speciesLocale: 'es',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.dist, '25');
  assert.equal(calls[0].params.maxResults, '10');
  assert.equal(calls[0].params.sppLocale, 'es');
  assert.ok(Math.abs(results[0].distanceKm - 11.1) < 0.2);
});

// ── Species name lookup ──

const taxonomy = [
  { speciesCode: 'houfin', comName: 'House Finch', sciName: 'Haemorhous mexicanus', bandingCodes: ['HOFI'] },
  { speciesCode: 'coohaw', comName: "Cooper's Hawk", sciName: 'Accipiter cooperii' },
  { speciesCode: 'amerob', comName: 'American Robin', sciName: 'Turdus migratorius' },
  { speciesCode: 'dupa1', comName: 'Duplicate Bird', sciName: 'Dupa one' },
  { speciesCode: 'dupa2', comName: 'Duplicate Bird', sciName: 'Dupa two' },
];

function taxonomyClient() {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: taxonomy }));
  return { client: createClient({ apiKey: 'k', fetchImpl, sleep: noSleep }), calls };
}

test('species codes resolve to the bird and its names', async () => {
  const { client } = taxonomyClient();
  assert.deepEqual(await resolveSpeciesCode(client, 'HouFin'), {
    speciesCode: 'houfin',
    comName: 'House Finch',
    sciName: 'Haemorhous mexicanus',
  });
});

test('four-letter banding codes resolve', async () => {
  assert.equal((await resolveSpeciesCode(taxonomyClient().client, 'HOFI')).speciesCode, 'houfin');
});

test('hyphens and apostrophes in names do not matter', async () => {
  assert.equal((await resolveSpeciesCode(taxonomyClient().client, 'coopers hawk')).speciesCode, 'coohaw');
});

test('a code-like entry missing from the list is still searched as a code', async () => {
  assert.equal((await resolveSpeciesCode(taxonomyClient().client, 'newsp1')).speciesCode, 'newsp1');
});

test('if the species list cannot load, codes still work', async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 500, body: '' }));
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep, maxRetries: 0 });
  assert.equal((await resolveSpeciesCode(client, 'houfin')).speciesCode, 'houfin');
  await assert.rejects(resolveSpeciesCode(client, 'House Finch'), /having trouble/);
});

test('the species list is requested without a key header when there is no key', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: [] }));
  await createClient({ apiKey: '', fetchImpl, sleep: noSleep }).get('/ref/taxonomy/ebird');
  assert.equal(calls[0].headers['x-ebirdapitoken'], undefined);
});

test('nearby species codes come from one recent-sightings request', async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: [{ speciesCode: 'amerob' }, { speciesCode: 'blujay' }, {}] }));
  const codes = await fetchNearbySpeciesCodes(createClient({ apiKey: 'k', fetchImpl, sleep: noSleep }), 40, -74);
  assert.deepEqual([...codes].sort(), ['amerob', 'blujay']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.dist, '50');
  assert.equal(calls[0].params.back, '30');
});

test('common names resolve, ignoring case and extra spaces', async () => {
  const { client } = taxonomyClient();
  const resolved = await resolveSpeciesCode(client, '  american   ROBIN ');
  assert.equal(resolved.speciesCode, 'amerob');
  assert.equal(resolved.comName, 'American Robin');
});

test('scientific names resolve', async () => {
  const { client } = taxonomyClient();
  assert.equal((await resolveSpeciesCode(client, 'haemorhous mexicanus')).speciesCode, 'houfin');
});

test('ambiguous names list the options', async () => {
  const { client } = taxonomyClient();
  await assert.rejects(resolveSpeciesCode(client, 'Duplicate Bird'), /matches more than one bird.*Dupa one.*Dupa two/);
});

test('unknown names explain what to try', async () => {
  const { client } = taxonomyClient();
  await assert.rejects(resolveSpeciesCode(client, 'Imaginary Bird'), /Couldn't find a bird called "Imaginary Bird"/);
});

test('the taxonomy is fetched once and then read from the cache', async () => {
  const { client, calls } = taxonomyClient();
  const cache = createTtlCache(new Map(), 60_000);
  await resolveSpeciesCode(client, 'House Finch', cache);
  await resolveSpeciesCode(client, 'American Robin', cache);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.cat, 'species');
});

test('server errors are explained without technical detail', async () => {
  for (const [status, pattern] of [[500, /having trouble/], [400, /Check the bird and the location/], [429, /busy/]]) {
    const { fetchImpl } = fakeFetch(() => ({ status, body: 'stack trace here' }));
    const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep, maxRetries: 0 });
    await assert.rejects(client.get('/data/obs/geo/recent'), (error) => {
      assert.match(error.message, pattern);
      assert.ok(!error.message.includes('stack trace'));
      return true;
    });
  }
});
