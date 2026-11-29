// Bird name suggestions for the Bird field. No DOM access, so it can be tested in Node.

/** Lowercase, no accents, hyphens as spaces, apostrophes dropped: "Cooper's Hawk" → "coopers hawk". */
export function normalizeName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[-–/().,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Prepares the eBird species list (speciesCode, comName, sciName, bandingCodes) for searching. */
export function buildSpeciesIndex(taxonomy) {
  return taxonomy.map((row) => {
    const com = normalizeName(row.comName);
    const sci = normalizeName(row.sciName);
    return {
      row,
      com,
      sci,
      comWords: com.split(' '),
      sciWords: sci.split(' '),
      codes: [row.speciesCode, ...(row.bandingCodes || [])].filter(Boolean).map((code) => code.toLowerCase()),
    };
  });
}

function score(entry, query, tokens, rawLower) {
  if (entry.codes.includes(rawLower)) return 0;
  if (entry.com.startsWith(query)) return 1;
  if (entry.com.includes(` ${query}`)) return 2;
  if (entry.sci.startsWith(query)) return 3;
  if (entry.sci.includes(` ${query}`)) return 4;
  // Every typed word starts a word of the name, in any order: "hawk red" → Red-tailed Hawk.
  if (tokens.length > 1 && tokens.every((token) => entry.comWords.some((word) => word.startsWith(token)))) return 5;
  if (entry.com.includes(query)) return 6;
  return Infinity;
}

/**
 * The best matches for what was typed, most likely first.
 * Species in `nearbyCodes` (seen near the pin recently) come before others with a weaker match type,
 * so "robin" near New York puts American Robin first.
 */
export function searchSpecies(index, input, limit = 8, nearbyCodes = null) {
  const query = normalizeName(input);
  if (query.length < 2) return [];
  const tokens = query.split(' ');
  const rawLower = String(input).trim().toLowerCase();
  const matches = [];
  for (const entry of index) {
    const value = score(entry, query, tokens, rawLower);
    if (value !== Infinity) matches.push({ entry, value });
  }
  const rank = (match) => (match.value === 0 ? 0 : nearbyCodes?.has(match.entry.row.speciesCode) ? 1 : 2);
  matches.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.value - b.value ||
      a.entry.row.comName.length - b.entry.row.comName.length ||
      a.entry.row.comName.localeCompare(b.entry.row.comName),
  );
  return matches.slice(0, limit).map((match) => match.entry.row);
}
