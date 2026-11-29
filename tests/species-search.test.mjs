import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildSpeciesIndex, normalizeName, searchSpecies } from '../assets/js/species-search.js';

const taxonomy = [
  { speciesCode: 'amerob', comName: 'American Robin', sciName: 'Turdus migratorius', bandingCodes: ['AMRO'] },
  { speciesCode: 'robacc1', comName: 'Robin Accentor', sciName: 'Prunella rubeculoides' },
  { speciesCode: 'pinrob1', comName: 'Pink Robin', sciName: 'Petroica rodinogaster' },
  { speciesCode: 'houfin', comName: 'House Finch', sciName: 'Haemorhous mexicanus', bandingCodes: ['HOFI'] },
  { speciesCode: 'coohaw', comName: "Cooper's Hawk", sciName: 'Accipiter cooperii' },
  { speciesCode: 'rethaw', comName: 'Red-tailed Hawk', sciName: 'Buteo jamaicensis' },
  { speciesCode: 'bkcchi', comName: 'Black-capped Chickadee', sciName: 'Poecile atricapillus' },
  { speciesCode: 'bucmot1', comName: 'Blue-crowned Motmot', sciName: 'Momotus coeruliceps' },
];
const index = buildSpeciesIndex(taxonomy);
const names = (input, nearby) => searchSpecies(index, input, 8, nearby).map((row) => row.comName);

test('names are normalized for matching', () => {
  assert.equal(normalizeName("  Cooper's  Hawk "), 'coopers hawk');
  assert.equal(normalizeName('Black-capped'), 'black capped');
  assert.equal(normalizeName('Héron'), 'heron');
});

test('fewer than two letters gives no suggestions', () => {
  assert.deepEqual(names('r'), []);
});

test('names starting with the text come first, then names with a word starting with it', () => {
  assert.deepEqual(names('robin'), ['Robin Accentor', 'Pink Robin', 'American Robin']);
});

test('species seen nearby are listed first', () => {
  assert.deepEqual(names('robin', new Set(['amerob'])), ['American Robin', 'Robin Accentor', 'Pink Robin']);
});

test('hyphens, apostrophes and word order do not matter', () => {
  assert.deepEqual(names('black capped'), ['Black-capped Chickadee']);
  assert.deepEqual(names('coopers'), ["Cooper's Hawk"]);
  assert.deepEqual(names('hawk red'), ['Red-tailed Hawk']);
});

test('scientific names and codes are matched', () => {
  assert.deepEqual(names('turdus'), ['American Robin']);
  assert.deepEqual(names('HOFI'), ['House Finch']);
  assert.deepEqual(names('houfin'), ['House Finch']);
});

test('the number of suggestions is limited', () => {
  assert.equal(searchSpecies(index, 'o', 8).length, 0);
  assert.equal(searchSpecies(index, 'ro', 2).length, 2);
});
