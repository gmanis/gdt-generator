import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNhlProjectedLines } from '../src/nhlProjectedLines.ts';

const url = 'https://www.nhl.com/news/nhl-lineup-projections-2026-27-season';
const players = [
  'Left One -- Center One -- Right One',
  'Left Two -- Center Two -- Right Two',
  'Jean-Luc Three -- Center Three -- Right Three',
  'Left Four – Center Four -- Right Four',
  'Defense One -- Defense Two',
  'Defense Three -- Defense Four',
  'Defense Five -- Defense Six',
  'First Goalie', 'Second Goalie',
];
const section = (name, rows = players) => `**${name} projected lineup**\n\n${rows.join('\n\n')}\n\n***Scratched:** Spare Player*\n\n**Status report**\nSome editorial notes.`;
const page = (body, date = '2026-12-06T18:48:00Z') => `<script type="application/ld&#x2B;json">${JSON.stringify({articleBody: body, datePublished:date, dateModified:date})}</script>`;

test('imports the requested team without prose or the opponent', () => {
  const result = parseNhlProjectedLines(page(`${section('Sharks')}\n${section('Penguins')}`), 'San Jose Sharks', '2026-12-06', url);
  assert.equal(result.forwards.length, 4);
  assert.equal(result.forwards[2][0], 'Jean-Luc Three');
  assert.deepEqual(result.defense[2], ['Defense Five', 'Defense Six']);
  assert.deepEqual(result.goalies, ['First Goalie', 'Second Goalie']);
  assert.equal(result.sourceUrl, url);
  assert.equal(result.projectedDate, '2026-12-06');
});

test('handles escaped dashes and an eleven-forward/seven-defense lineup', () => {
  const rows = [...players];
  rows[2] = rows[2].replace('--', '\\--');
  rows[3] = 'Left Four -- Center Four';
  rows.splice(7, 0, 'Seventh Defender');
  const result = parseNhlProjectedLines(page(section('Kraken', rows)), 'Seattle Kraken', '2026-12-06', url);
  assert.deepEqual(result.forwards[3], ['Left Four', 'Center Four', '']);
  assert.deepEqual(result.extraDefense, ['Seventh Defender']);
  assert.deepEqual(result.goalies, ['First Goalie', 'Second Goalie']);
});

test('rejects stale dates, missing teams, missing metadata, and changed formatting', () => {
  assert.throws(() => parseNhlProjectedLines(page(section('Sharks')), 'San Jose Sharks', '2026-12-05', url), /not 2026-12-05/);
  assert.throws(() => parseNhlProjectedLines(page(section('Sharks')), 'New York Rangers', '2026-12-06', url), /not published/);
  assert.throws(() => parseNhlProjectedLines('<html>Blocked</html>', 'San Jose Sharks', '2026-12-06', url), /metadata/);
  assert.throws(() => parseNhlProjectedLines(page(section('Sharks', ['Unexpected paragraph'])), 'San Jose Sharks', '2026-12-06', url), /format/);
});

test('distinguishes tomorrow’s games embedded in today’s article', () => {
  const html = page(`${section('Sharks')}## **MONDAY**\n${section('Avalanche')}`);
  assert.throws(() => parseNhlProjectedLines(html, 'Colorado Avalanche', '2026-12-06', url), /for 2026-12-07/);
  const result = parseNhlProjectedLines(html, 'Colorado Avalanche', '2026-12-07', url);
  assert.equal(result.projectedDate, '2026-12-07');
});

test('uses the publication day in Eastern time across UTC midnight', () => {
  const html = page(section('Sharks'), '2026-12-07T01:30:00Z');
  assert.equal(parseNhlProjectedLines(html, 'San Jose Sharks', '2026-12-06', url).projectedDate, '2026-12-06');
});
