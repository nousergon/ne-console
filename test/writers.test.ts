import assert from 'node:assert/strict';
import { test } from 'node:test';
import { text } from '../src/text.ts';
import { writers } from '../src/writers.ts';

const at = '2026-12-28T18:00:00Z';
const now = new Date(at);
const review = { table: 'review', whose: 'own', first: true, at, writer: 'a', reviewer: 'r', level: 3, refused: false };

/** The table's lines, heads first. */
const lines = (rows: Record<string, unknown>[]) =>
  text(writers(rows, now))
    .split('\n')
    .filter((line) => line.startsWith('|') && !line.startsWith('| ---'));

test('each size keeps its own share, ten reviews earn a percent, and an old review counts nowhere', () => {
  const rows = [
    ...Array.from({ length: 10 }, (_, i) => ({ ...review, level: 1, refused: i < 4 })),
    ...Array.from({ length: 9 }, (_, i) => ({ ...review, refused: i < 1 })),
    { ...review, level: undefined },
    { ...review, at: '2026-12-20T18:00:00Z' },
  ];
  assert.deepEqual(lines(rows), [
    '| Writer | Size 1 | Size 2 | Size 3 | Size 4 | Size 5 | Not rated |',
    '| a | 60% (6 of 10) | – | 8 of 9 | – | – | 1 of 1 |',
  ]);
  assert.match(text(writers(rows, now)), /\nNo model reviews its own work, so the reviewers differ/);
});

test('a size outside 1 to 5 is not rated, never a size of its own', () => {
  const rows = [0, 6, 2.5, '3', null].map((level) => ({ ...review, level }));
  assert.equal(lines(rows)[1], '| a | – | – | – | – | – | 5 of 5 |');
});

test('later reviews, threads and dates outside the week do not count as first reviews', () => {
  const rows = [
    { ...review, first: false },
    { ...review, whose: 'threads' },
    { ...review, at: '2026-12-20T18:00:00Z' },
    { ...review, at: '2026-12-21T17:59:59Z', refused: undefined },
    { ...review, at: '2026-12-28T18:00:01Z' },
  ];
  assert.match(writers(rows, now), /No first review in the last 7 days\./);
  assert.match(writers([{ ...review, table: 'pair' }], now), /Not known: the record has no review rows\./);
});

test('a missing refusal, broken date or non-text writer is reported and never adds a pass', () => {
  const rows = [
    { ...review, refused: true },
    { ...review, refused: undefined },
    { ...review, at: 'bad' },
    { ...review, writer: 1 },
  ];
  const html = writers(rows, now);
  assert.match(html, /Not known: 3 of 4 review rows were left out/);
  assert.match(html, /<td>0 of 1<\/td>/);
  assert.doesNotMatch(writers(rows.slice(1), now), /No first review/);
});

test('repeated keys do not inflate the omission count or hide a complete review', () => {
  const incomplete = { ...review, key: 'one', refused: undefined };
  const missing = { ...incomplete, key: 'two' };
  const html = writers([incomplete, { ...review, key: 'one' }, missing, { ...missing }], now);
  assert.match(html, /Not known: 1 of 2 review rows were left out/);
  assert.match(html, /<td>1 of 1<\/td>/);
});

test('a repeated key counts once, so it cannot put a writer above a busier one', () => {
  const other = { ...review, writer: 'b', key: 'one' };
  const rows = [other, { ...other }, { ...other }, review, { ...review, level: 5 }];
  assert.deepEqual(lines(rows), [
    '| Writer | Size 1 | Size 2 | Size 3 | Size 4 | Size 5 |',
    '| a | – | – | 1 of 1 | – | 1 of 1 |',
    '| b | – | – | 1 of 1 | – | – |',
  ]);
});
