// Turns eBird results into map markers, table rows and exports.
// Ported from the display helpers in django_interface/ebird_large_radius/views.py.
// No DOM access, so it can be tested in Node.

function countOrOne(howMany) {
  const value = Number.parseInt(howMany, 10);
  return Number.isFinite(value) && value >= 1 ? value : 1;
}

/** One marker per rounded (4-decimal) location, with species and individual counts. */
export function buildLocationMarkers(observations) {
  const buckets = new Map();
  for (const obs of observations) {
    const lat = Number(obs.lat);
    const lng = Number(obs.lng);
    if (obs.lat == null || obs.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const key = `${lat.toFixed(4)}:${lng.toFixed(4)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { lat, lng, locName: obs.locName || '', speciesCodes: new Set(), individualsCount: 0 };
      buckets.set(key, bucket);
    }
    const code = String(obs.speciesCode || obs.sciName || '').trim();
    if (code) bucket.speciesCodes.add(code);
    bucket.individualsCount += countOrOne(obs.howMany);
  }
  return [...buckets.values()].map((bucket) => ({
    lat: bucket.lat,
    lng: bucket.lng,
    locName: bucket.locName,
    speciesCount: bucket.speciesCodes.size,
    individualsCount: bucket.individualsCount,
  }));
}

/** Ranks hotspots by unique species and totals the counts for the summary line. */
export function buildAccurateHotspotDisplay(summaries, fetchedHotspotCount, topHotspots = 0) {
  const allCodes = new Set();
  let totalIndividualsCount = 0;
  const computed = summaries.map((item) => {
    for (const code of item.speciesCodes) allCodes.add(code);
    const individualsCount = Number(item.individualsCount) || 0;
    if (individualsCount > 0) totalIndividualsCount += individualsCount;
    return {
      locId: item.locId,
      locName: item.locName,
      lat: item.lat,
      lng: item.lng,
      speciesCount: item.speciesCodes.length,
      individualsCount,
      species: item.species,
    };
  });
  computed.sort((a, b) => b.speciesCount - a.speciesCount);
  return {
    hotspots: topHotspots > 0 ? computed.slice(0, topHotspots) : computed,
    totalSpeciesCount: allCodes.size,
    totalIndividualsCount,
    fetchedHotspotCount,
  };
}

/** Ranks hotspots by the highest count of the one species. */
export function buildSpeciesHotspotDisplay(summaries, fetchedHotspotCount, topHotspots = 0) {
  let maxCountOverall = 0;
  const computed = [];
  for (const item of summaries) {
    const [sp] = item.species || [];
    if (!sp) continue;
    // maxCount is -1 when every report was "X" (present, not counted).
    const maxCount = Math.max(0, Number.parseInt(sp.maxCount, 10) || 0);
    if (maxCount > maxCountOverall) maxCountOverall = maxCount;
    computed.push({
      locId: item.locId,
      locName: item.locName,
      lat: item.lat,
      lng: item.lng,
      maxCount,
      species: item.species,
    });
  }
  computed.sort((a, b) => b.maxCount - a.maxCount);
  return {
    hotspots: topHotspots > 0 ? computed.slice(0, topHotspots) : computed,
    maxCountOverall,
    fetchedHotspotCount,
  };
}

/** "Name [code] (max N)" for a species line in popups and CSVs. */
export function speciesLine(sp) {
  const name = sp.comName || sp.sciName || sp.code || '';
  const code = sp.code || '';
  const base = name && code && name !== code ? `${name} [${code}]` : name || code;
  return Number.isFinite(sp.maxCount) && sp.maxCount > 0 ? `${base} (max ${sp.maxCount})` : base;
}

/** "Mallard (12)" for map popups; the count is left out when it wasn't recorded. */
export function speciesLabel(sp) {
  const name = sp.comName || sp.sciName || sp.code || '';
  return Number.isFinite(sp.maxCount) && sp.maxCount > 0 ? `${name} (${sp.maxCount})` : name;
}

/**
 * eBird dates ("2026-11-27 08:00" or "2026-11-27") as "Nov 27, 8:00 AM" in the reader's locale.
 * The year is shown only when it isn't the current one.
 */
export function formatObsDate(obsDt, { locale, now = new Date() } = {}) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(obsDt || '');
  if (!match) return obsDt || '';
  const [, year, month, day, hour, minute] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour || 0), Number(minute || 0));
  const options = { month: 'short', day: 'numeric' };
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  if (hour !== undefined) {
    options.hour = 'numeric';
    options.minute = '2-digit';
  }
  return new Intl.DateTimeFormat(locale, options).format(date);
}

export function sortSpeciesByCount(species) {
  return [...(species || [])].sort((a, b) => (b.maxCount > 0 ? b.maxCount : 0) - (a.maxCount > 0 ? a.maxCount : 0));
}

// ── Exports ──

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(headers, rows) {
  return [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A standalone HTML page that redraws the markers with Leaflet.
 * Each marker is { lat, lng, value, title, lines: [string] }.
 */
export function mapExportHtml({ title, markers, valueLabel }) {
  // Escape "<" so names cannot close the script tag.
  const data = JSON.stringify({ markers, valueLabel }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="">
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif}#map{height:100%}.lines{max-height:150px;overflow-y:auto;font-size:0.85rem;margin-top:4px}</style>
</head>
<body>
<div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>
<script>
var data = ${data};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
var map = L.map('map').setView([0, 0], 2);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map);
var max = 0;
data.markers.forEach(function (m) { if (m.value > max) max = m.value; });
var layers = data.markers.map(function (m) {
  var ratio = max ? Math.max(0, m.value) / max : 0;
  var lines = (m.lines || []).map(esc).join('<br>');
  return L.circleMarker([m.lat, m.lng], {radius: 6 + ratio * 18, color: '#1b6b4a', fillColor: '#2d9b6a', fillOpacity: 0.65, weight: 1})
    .bindPopup('<strong>' + esc(m.title) + '</strong><br>' + esc(m.value) + ' ' + esc(data.valueLabel) + (lines ? '<div class="lines">' + lines + '</div>' : ''))
    .addTo(map);
});
if (layers.length) map.fitBounds(L.featureGroup(layers).getBounds().pad(0.3));
</script>
</body>
</html>
`;
}
