import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildAccurateHotspotDisplay,
  buildLocationMarkers,
  buildSpeciesHotspotDisplay,
  escapeHtml,
  formatObsDate,
  mapExportHtml,
  speciesLabel,
  speciesLine,
  toCsv,
} from '../assets/js/aggregate.js';

test('observations are grouped by rounded location', () => {
  const markers = buildLocationMarkers([
    { lat: 40.12341, lng: -74.5, locName: 'Pond', speciesCode: 'mallar3', howMany: 3 },
    { lat: 40.12344, lng: -74.5, locName: 'Pond', speciesCode: 'cangoo' },
    { lat: 40.12344, lng: -74.5, speciesCode: 'mallar3', howMany: 0 },
    { lat: 41, lng: -75, locName: 'Woods', speciesCode: 'amerob', howMany: 'X' },
    { lat: null, lng: -75, speciesCode: 'nolat' },
  ]);
  assert.equal(markers.length, 2);
  const pond = markers.find((m) => m.locName === 'Pond');
  assert.equal(pond.speciesCount, 2);
  // 3 + 1 (no count) + 1 (zero counts as one)
  assert.equal(pond.individualsCount, 5);
  assert.equal(markers.find((m) => m.locName === 'Woods').individualsCount, 1);
});

test('accurate hotspots are ranked by species count and totalled', () => {
  const display = buildAccurateHotspotDisplay(
    [
      { locId: 'A', locName: 'A', lat: 1, lng: 1, speciesCodes: ['x'], species: [], individualsCount: 4 },
      { locId: 'B', locName: 'B', lat: 2, lng: 2, speciesCodes: ['x', 'y', 'z'], species: [], individualsCount: 10 },
      { locId: 'C', locName: 'C', lat: 3, lng: 3, speciesCodes: ['y', 'w'], species: [], individualsCount: 0 },
    ],
    3,
    2,
  );
  assert.deepEqual(display.hotspots.map((h) => h.locId), ['B', 'C']);
  assert.equal(display.totalSpeciesCount, 4);
  assert.equal(display.totalIndividualsCount, 14);
  assert.equal(display.fetchedHotspotCount, 3);
});

test('species hotspots rank by max count and treat uncounted reports as zero', () => {
  const display = buildSpeciesHotspotDisplay(
    [
      { locId: 'A', lat: 1, lng: 1, species: [{ code: 'houfin', maxCount: -1 }] },
      { locId: 'B', lat: 2, lng: 2, species: [{ code: 'houfin', maxCount: 9 }] },
    ],
    5,
  );
  assert.deepEqual(display.hotspots.map((h) => [h.locId, h.maxCount]), [['B', 9], ['A', 0]]);
  assert.equal(display.maxCountOverall, 9);
});

test('species lines show name, code and count', () => {
  assert.equal(speciesLine({ comName: 'Mallard', code: 'mallar3', maxCount: 7 }), 'Mallard [mallar3] (max 7)');
  assert.equal(speciesLine({ comName: 'Mallard', code: 'mallar3', maxCount: -1 }), 'Mallard [mallar3]');
  assert.equal(speciesLine({ code: 'mallar3' }), 'mallar3');
});

test('CSV cells with commas, quotes or newlines are quoted', () => {
  assert.equal(
    toCsv(['name', 'n'], [['Pond, "North"', 3], ['Line\nbreak', null]]),
    'name,n\n"Pond, ""North""",3\n"Line\nbreak",',
  );
});

test('HTML is escaped', () => {
  assert.equal(escapeHtml('<b a="1">&\'</b>'), '&lt;b a=&quot;1&quot;&gt;&amp;&#39;&lt;/b&gt;');
});

test('the exported map cannot be broken out of by a location name', () => {
  const html = mapExportHtml({
    title: 'Map <x>',
    markers: [{ lat: 1, lng: 2, value: 3, title: '</script><script>alert(1)</script>', lines: [] }],
    valueLabel: 'species observed',
  });
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.ok(html.includes('\\u003c/script>'));
  assert.ok(html.includes('<title>Map &lt;x&gt;</title>'));
  assert.ok(html.includes('L.circleMarker'));
});

test('popup species labels are just the name and count', () => {
  assert.equal(speciesLabel({ comName: 'Mallard', code: 'mallar3', maxCount: 12 }), 'Mallard (12)');
  assert.equal(speciesLabel({ comName: 'Mallard', code: 'mallar3', maxCount: -1 }), 'Mallard');
});

test('eBird dates are shown in a readable form', () => {
  const now = new Date(2026, 10, 28);
  assert.equal(formatObsDate('2026-11-27 08:05', { locale: 'en-US', now }), 'Nov 27, 8:05 AM');
  assert.equal(formatObsDate('2026-11-27', { locale: 'en-US', now }), 'Nov 27');
  assert.equal(formatObsDate('2025-12-31 18:00', { locale: 'en-US', now }), 'Dec 31, 2025, 6:00 PM');
  assert.equal(formatObsDate('', { locale: 'en-US', now }), '');
  assert.equal(formatObsDate('not a date', { locale: 'en-US', now }), 'not a date');
});
