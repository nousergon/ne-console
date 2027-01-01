import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/shipru.ts';
import { text } from '../src/text.ts';
import { writers } from '../src/writers.ts';

const at = '2026-12-28T18:00:00Z';
const now = new Date(at);
const review = { table: 'review', whose: 'own', first: true, at, writer: 'a', complexity: 'mid', refused: false };

test('mid and medium reach ten first reviews together and four refusals leave six passes', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ...review,
    complexity: i % 2 ? 'mid' : 'medium',
    refused: i < 4,
  }));
  assert.match(text(writers(rows, now)), /\| a \| mid \| 10 \| 60\.0% \(6 of 10\) \|/);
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
  assert.match(html, /too few \(0 of 1\)/);
  assert.doesNotMatch(writers(rows.slice(1), now), /No first review/);
});

test('repeated keys do not inflate the omission count or hide a complete review', () => {
  const incomplete = { ...review, key: 'one', refused: undefined };
  const missing = { ...incomplete, key: 'two' };
  const html = writers([incomplete, { ...review, key: 'one' }, missing, { ...missing }], now);
  assert.match(html, /Not known: 1 of 2 review rows were left out/);
  assert.match(html, /too few \(1 of 1\)/);
});

test('a repeated key counts once and writers stay together by total, then in level order', () => {
  const other = { ...review, writer: 'b', key: 'one' };
  const rows = [
    other,
    { ...other },
    { ...other, key: 'two' },
    ...['other', 'high', 'mid', 'low'].map((complexity) => ({ ...review, complexity })),
  ];
  const lines = text(writers(rows, now))
    .split('\n')
    .filter((line) => /^\| [ab] /.test(line));
  assert.deepEqual(
    lines.map((line) => line.split(' | ')[1]),
    ['low', 'mid', 'high', 'not rated', 'mid'],
  );
  assert.equal(lines.at(-1), '| b | mid | 2 | too few (2 of 2) |');
});

test('the text page shows writers before pairs only while the record is fresh', () => {
  const view = (generated_utc: string) => text(page({ generated_utc, rows: [review] }, '', '', now));
  assert.match(view(at), /How often each writer.*\| a \| mid \| 1 \|.*Which writer and reviewer pairs/s);
  assert.doesNotMatch(view('2026-12-28T16:00:00Z'), /How often each writer/);
});
