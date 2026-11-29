// The five tools: their form fields (based on forms.py), how each one searches, and how results are shown.
// Wording is for a general audience; the CSV exports keep the full eBird detail.

import {
  hotspotSpeciesSummary,
  resolveSpeciesCode,
  searchNearestSpecies,
  searchRecentObservations,
  searchRecentSpeciesObservations,
  speciesHotspotSummary,
} from './ebird.js';
import {
  buildAccurateHotspotDisplay,
  buildLocationMarkers,
  buildSpeciesHotspotDisplay,
  formatObsDate,
  sortSpeciesByCount,
  speciesLabel,
  speciesLine,
} from './aggregate.js';

// ── Shared field definitions ──

const latitude = {
  name: 'latitude',
  label: 'Latitude',
  type: 'number',
  required: true,
  min: -90,
  max: 90,
  initial: '40.7812',
  placeholder: '40.7812',
};
const longitude = {
  name: 'longitude',
  label: 'Longitude',
  type: 'number',
  required: true,
  min: -180,
  max: 180,
  initial: '-73.9665',
  placeholder: '-73.9665',
};
const radius = {
  name: 'radius_km',
  label: 'Search radius (km)',
  type: 'number',
  required: true,
  min: 1,
  max: 300,
  initial: '50',
  help: 'How far from the pin to look, up to 300 km.',
};
const backOptional = {
  name: 'back',
  label: 'Days back',
  type: 'number',
  integer: true,
  min: 1,
  max: 30,
  placeholder: '14',
  help: 'Only sightings from the last 1–30 days. Leave blank for 14.',
};
const backRequired = {
  name: 'back',
  label: 'Days back',
  type: 'number',
  integer: true,
  required: true,
  min: 1,
  max: 30,
  initial: '30',
  help: 'Only sightings from the last 1–30 days.',
};
const onlyHotspots = { name: 'only_hotspots', label: 'Only birding hotspots', type: 'checkbox' };
const includeProvisional = (initial) => ({
  name: 'include_provisional',
  label: 'Include sightings not yet reviewed',
  type: 'checkbox',
  initial,
});
const maxHotspots = {
  name: 'max_hotspots',
  label: 'Hotspots to check',
  type: 'number',
  integer: true,
  required: true,
  min: 0,
  initial: '50',
  help: 'More hotspots take longer. Enter 0 to check them all.',
};
const topHotspots = {
  name: 'top_hotspots',
  label: 'Show only the top',
  type: 'number',
  integer: true,
  min: 1,
  help: 'How many hotspots to list. Leave blank to list them all.',
};
const species = {
  name: 'species',
  label: 'Bird',
  type: 'text',
  required: true,
  placeholder: 'House Finch',
  help: 'Start typing to see suggestions. Common or scientific name.',
};

// ── Shared result pieces ──

const link = (text, href) => ({ link: text, href });
const formatNumber = (n) => Number(n || 0).toLocaleString();
// "1 sighting" / "3 sightings" — only the word; the number is shown separately.
const plural = (n, one, many) => (n === 1 ? one : many);
const checklistCell = (obs) =>
  obs.subId ? link('View', `https://ebird.org/checklist/${encodeURIComponent(obs.subId)}`) : '';
const hotspotCell = (hs) => link(hs.locName || 'Unnamed hotspot', `https://ebird.org/hotspot/${encodeURIComponent(hs.locId)}`);
const birdCell = (obs) => ({ text: obs.comName || obs.sciName || 'Unknown bird', sub: obs.comName ? obs.sciName : '' });
const countCell = (obs) => (obs.howMany == null ? 'Seen' : formatNumber(obs.howMany));
const formatKm = (km) => (km == null ? '' : `${km < 10 ? km.toFixed(1) : Math.round(km)} km`);

function speciesName(result) {
  const sp = result.species;
  return sp.comName || result.observations?.find((obs) => obs.comName)?.comName || sp.speciesCode;
}

function locationMarkerView(markers, { withSpecies }) {
  return markers.map((loc) => ({
    lat: loc.lat,
    lng: loc.lng,
    title: loc.locName || 'Unnamed place',
    values: withSpecies
      ? { species: loc.speciesCount, individuals: loc.individualsCount }
      : { individuals: loc.individualsCount },
    lines: [],
  }));
}

function locationCsv(markers, withSpecies) {
  return {
    headers: withSpecies
      ? ['locName', 'lat', 'lng', 'speciesCount', 'individualsCount']
      : ['locName', 'lat', 'lng', 'individualsCount'],
    rows: markers.map((m) =>
      withSpecies
        ? [m.locName, m.lat, m.lng, m.speciesCount, m.individualsCount]
        : [m.locName, m.lat, m.lng, m.individualsCount],
    ),
  };
}

const observationColumns = ({ withCount = false, withDistance = false } = {}) => [
  { label: 'Bird', cell: birdCell },
  ...(withCount ? [{ label: 'Count', cell: countCell }] : []),
  { label: 'Date', cell: (obs) => formatObsDate(obs.obsDt) },
  { label: 'Place', cell: (obs) => obs.locName || '' },
  ...(withDistance ? [{ label: 'Distance', cell: (obs) => formatKm(obs.distanceKm) }] : []),
  { label: 'Checklist', cell: checklistCell },
];

const birdsLabel = { individuals: 'birds' };

// ── Tools ──

export const TOOLS = [
  {
    id: 'fast-overview',
    file: 'fast-overview.html',
    navLabel: 'Recent sightings',
    icon: '🔍',
    title: 'Recent sightings',
    description: 'See the birds reported recently around a place, even across a wide area.',
    cardDescription: 'See the birds reported recently around a place. Bigger circles mean more species or more birds.',
    submitLabel: 'Find sightings',
    progressTitle: 'Finding recent sightings…',
    logLabel: null,
    countLabel: 'area',
    emptyIcon: '🗺️',
    emptyText: 'Run a search to see recent sightings on the map. Bigger circles mean more species or more birds.',
    fields: [latitude, longitude, radius, backOptional, onlyHotspots],
    metrics: ['species', 'individuals'],
    async run({ client, values, onProgress }) {
      const observations = await searchRecentObservations(
        client,
        {
          lat: values.latitude,
          lng: values.longitude,
          radiusKm: values.radius_km,
          back: values.back,
          onlyHotspots: values.only_hotspots,
        },
        onProgress,
      );
      return { observations, locations: buildLocationMarkers(observations) };
    },
    view(result) {
      return {
        meta: [{ count: result.observations.length }, plural(result.observations.length, ' recent sighting', ' recent sightings')],
        columns: observationColumns(),
        rows: result.observations,
        markers: locationMarkerView(result.locations, { withSpecies: true }),
        metricLabels: { species: 'species', individuals: 'birds' },
        csv: { filename: 'ebird_recent_sightings.csv', ...locationCsv(result.locations, true) },
        mapFilename: 'ebird_recent_sightings_map.html',
      };
    },
  },
  {
    id: 'species-overview',
    file: 'species-overview.html',
    navLabel: 'Species sightings',
    icon: '🦅',
    title: 'Species sightings',
    description: 'See where one kind of bird has been reported recently.',
    cardDescription: 'See where one kind of bird has been reported recently, and how many were seen at each place.',
    submitLabel: 'Find sightings',
    progressTitle: 'Finding sightings…',
    logLabel: null,
    countLabel: 'area',
    emptyIcon: '🦜',
    emptyText: 'Enter a bird and run a search to see where it was reported. Bigger circles mean more birds.',
    fields: [species, latitude, longitude, radius, backOptional, onlyHotspots],
    metrics: ['individuals'],
    async run({ client, values, onProgress, taxonomyCache }) {
      onProgress({ type: 'discovering', name: 'Looking up the bird…', current: 0, total: 0 });
      const resolved = await resolveSpeciesCode(client, values.species, taxonomyCache);
      const observations = await searchRecentSpeciesObservations(
        client,
        {
          speciesCode: resolved.speciesCode,
          lat: values.latitude,
          lng: values.longitude,
          radiusKm: values.radius_km,
          back: values.back,
          onlyHotspots: values.only_hotspots,
        },
        onProgress,
      );
      return { species: resolved, observations, locations: buildLocationMarkers(observations) };
    },
    view(result) {
      return {
        meta: [
          { count: result.observations.length },
          `${plural(result.observations.length, ' sighting', ' sightings')} of ${speciesName(result)}`,
        ],
        columns: observationColumns({ withCount: true }),
        rows: result.observations,
        markers: locationMarkerView(result.locations, { withSpecies: false }),
        metricLabels: birdsLabel,
        csv: { filename: 'ebird_species_sightings.csv', ...locationCsv(result.locations, false) },
        mapFilename: 'ebird_species_sightings_map.html',
      };
    },
  },
  {
    id: 'accurate-hotspots',
    file: 'accurate-hotspots.html',
    navLabel: 'Top hotspots',
    icon: '📊',
    title: 'Top hotspots',
    description: 'Find the birding hotspots with the most species seen recently. Tap a hotspot to see its birds.',
    cardDescription: 'Find the birding hotspots with the most species seen recently, with the list of birds at each one.',
    submitLabel: 'Find top hotspots',
    progressTitle: 'Counting birds at hotspots…',
    logLabel: 'hotspots checked',
    countLabel: 'hotspot',
    emptyIcon: '📊',
    emptyText: 'Run a search to rank nearby hotspots. Bigger circles mean more species or more birds.',
    fields: [latitude, longitude, radius, backRequired, includeProvisional(true), maxHotspots, topHotspots],
    metrics: ['species', 'individuals'],
    async run({ client, values, onProgress, hotspotCache }) {
      const { summaries, fetchedHotspotCount } = await hotspotSpeciesSummary(
        client,
        {
          lat: values.latitude,
          lng: values.longitude,
          radiusKm: values.radius_km,
          back: values.back,
          includeProvisional: values.include_provisional,
          maxHotspots: values.max_hotspots,
          cache: hotspotCache,
        },
        onProgress,
      );
      return buildAccurateHotspotDisplay(summaries, fetchedHotspotCount, values.top_hotspots || 0);
    },
    view(result) {
      const shownAll = result.hotspots.length === result.fetchedHotspotCount;
      return {
        meta: [
          { count: result.hotspots.length },
          shownAll
            ? plural(result.hotspots.length, ' hotspot', ' hotspots')
            : ` top hotspots of ${result.fetchedHotspotCount} checked`,
          ` · ${formatNumber(result.totalSpeciesCount)} species · ${formatNumber(result.totalIndividualsCount)}`,
          plural(result.totalIndividualsCount, ' bird counted', ' birds counted'),
        ],
        columns: [
          { label: 'Hotspot', cell: hotspotCell },
          { label: 'Species', cell: (hs) => formatNumber(hs.speciesCount) },
          { label: 'Birds counted', cell: (hs) => formatNumber(hs.individualsCount) },
        ],
        rows: result.hotspots,
        markers: result.hotspots.map((hs) => ({
          lat: hs.lat,
          lng: hs.lng,
          title: hs.locName || 'Unnamed hotspot',
          values: { species: hs.speciesCount, individuals: hs.individualsCount },
          lines: sortSpeciesByCount(hs.species).map(speciesLabel),
        })),
        metricLabels: { species: 'species', individuals: 'birds counted' },
        csv: {
          filename: 'ebird_top_hotspots.csv',
          headers: ['locId', 'locName', 'lat', 'lng', 'speciesCount', 'individualsCount', 'speciesList'],
          rows: result.hotspots.map((hs) => [
            hs.locId,
            hs.locName,
            hs.lat,
            hs.lng,
            hs.speciesCount,
            hs.individualsCount,
            sortSpeciesByCount(hs.species).map(speciesLine).join('; '),
          ]),
        },
        mapFilename: 'ebird_top_hotspots_map.html',
      };
    },
  },
  {
    id: 'species-hotspots',
    file: 'species-hotspots.html',
    navLabel: 'Species hotspots',
    icon: '🔥',
    title: 'Species hotspots',
    description: 'Find the hotspots where a particular bird has been seen, ranked by the highest count.',
    cardDescription: 'Find the hotspots where a particular bird has been seen, ranked by the highest count.',
    submitLabel: 'Find hotspots',
    progressTitle: 'Checking hotspots…',
    logLabel: 'hotspots checked',
    countLabel: 'hotspot',
    emptyIcon: '🔥',
    emptyText: 'Enter a bird and run a search to see the hotspots where it was seen. Bigger circles mean more birds.',
    fields: [species, latitude, longitude, radius, backRequired, includeProvisional(true), maxHotspots, topHotspots],
    metrics: ['individuals'],
    async run({ client, values, onProgress, hotspotCache, taxonomyCache }) {
      onProgress({ type: 'discovering', name: 'Looking up the bird…', current: 0, total: 0 });
      const resolved = await resolveSpeciesCode(client, values.species, taxonomyCache);
      const { summaries, fetchedHotspotCount } = await speciesHotspotSummary(
        client,
        {
          speciesCode: resolved.speciesCode,
          lat: values.latitude,
          lng: values.longitude,
          radiusKm: values.radius_km,
          back: values.back,
          includeProvisional: values.include_provisional,
          maxHotspots: values.max_hotspots,
          cache: hotspotCache,
        },
        onProgress,
      );
      return {
        species: resolved,
        ...buildSpeciesHotspotDisplay(summaries, fetchedHotspotCount, values.top_hotspots || 0),
      };
    },
    view(result) {
      const name = result.species.comName || result.hotspots[0]?.species[0]?.comName || result.species.speciesCode;
      return {
        meta: [
          { count: result.hotspots.length },
          `${plural(result.hotspots.length, ' hotspot', ' hotspots')} with ${name} (of ${result.fetchedHotspotCount} checked)`,
          result.maxCountOverall > 0 ? ` · highest count ${formatNumber(result.maxCountOverall)}` : '',
        ],
        columns: [
          { label: 'Hotspot', cell: hotspotCell },
          { label: 'Highest count', cell: (hs) => (hs.maxCount > 0 ? formatNumber(hs.maxCount) : 'Seen, not counted') },
        ],
        rows: result.hotspots,
        markers: result.hotspots.map((hs) => ({
          lat: hs.lat,
          lng: hs.lng,
          title: hs.locName || 'Unnamed hotspot',
          values: { individuals: hs.maxCount },
          lines: [],
        })),
        metricLabels: { individuals: 'birds at most' },
        csv: {
          filename: 'ebird_species_hotspots.csv',
          headers: ['locId', 'locName', 'lat', 'lng', 'maxIndividuals', 'species'],
          rows: result.hotspots.map((hs) => [
            hs.locId,
            hs.locName,
            hs.lat,
            hs.lng,
            hs.maxCount,
            hs.species.map(speciesLine).join('; '),
          ]),
        },
        mapFilename: 'ebird_species_hotspots_map.html',
      };
    },
  },
  {
    id: 'nearest-species',
    file: 'nearest-species.html',
    navLabel: 'Nearest sightings',
    icon: '📡',
    title: 'Nearest sightings',
    description: 'Find the closest recent sightings of a particular bird.',
    cardDescription: 'Find the closest recent sightings of a particular bird, starting from any place on the map.',
    submitLabel: 'Find nearest sightings',
    progressTitle: 'Finding the nearest sightings…',
    logLabel: null,
    countLabel: 'area',
    emptyIcon: '🎯',
    emptyText: 'Enter a bird and run a search to see its closest recent sightings, nearest first.',
    fields: [
      species,
      latitude,
      longitude,
      {
        name: 'distance_km',
        label: 'Search radius (km)',
        type: 'number',
        min: 1,
        max: 300,
        placeholder: '50',
        help: 'Optional. How far from the pin to look, up to 300 km.',
      },
      backOptional,
      onlyHotspots,
      includeProvisional(false),
      {
        name: 'max_results',
        label: 'Maximum results (optional)',
        type: 'number',
        integer: true,
        min: 1,
        max: 3000,
      },
    ],
    metrics: ['individuals'],
    async run({ client, values, onProgress, taxonomyCache }) {
      onProgress({ type: 'discovering', name: 'Looking up the bird…', current: 0, total: 0 });
      const resolved = await resolveSpeciesCode(client, values.species, taxonomyCache);
      const observations = await searchNearestSpecies(
        client,
        {
          speciesCode: resolved.speciesCode,
          lat: values.latitude,
          lng: values.longitude,
          back: values.back,
          onlyHotspots: values.only_hotspots,
          includeProvisional: values.include_provisional,
          maxResults: values.max_results,
          distanceKm: values.distance_km,
        },
        onProgress,
      );
      return { species: resolved, observations, locations: buildLocationMarkers(observations) };
    },
    view(result) {
      return {
        meta: [
          { count: result.observations.length },
          `${plural(result.observations.length, ' nearest sighting', ' nearest sightings')} of ${speciesName(result)}`,
        ],
        columns: observationColumns({ withCount: true, withDistance: true }),
        rows: result.observations,
        markers: locationMarkerView(result.locations, { withSpecies: false }),
        metricLabels: birdsLabel,
        csv: { filename: 'ebird_nearest_sightings.csv', ...locationCsv(result.locations, false) },
        mapFilename: 'ebird_nearest_sightings_map.html',
      };
    },
  },
];

export function toolById(id) {
  return TOOLS.find((tool) => tool.id === id);
}
