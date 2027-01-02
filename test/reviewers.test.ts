import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '../src/record.ts';
import { reviewers } from '../src/reviewers.ts';
import { text } from '../src/text.ts';
import { writers } from '../src/writers.ts';

const at = '2028-01-28T18:00:00Z';
const now = new Date(at);
const review = { table: 'review', whose: 'own', first: true, at, writer: 'w', reviewer: 'a', level: 3, refused: false };
const lines = (html: string) =>
  text(html)
    .split('\n')
    .filter((line) => line.startsWith('|') && !line.startsWith('| ---'));

test('a later review counts as a first one, a repeated one twice, or a pass as a refusal', () => {
  const later = { ...review, first: false };
  const rows = [
    { ...review, reviewer: 'b', key: 'one', refused: true },
    { ...review, reviewer: 'b', key: 'one', refused: true },
    ...Array.from({ length: 10 }, (_, i) => ({ ...review, refused: i < 3 })),
    ...Array.from({ length: 9 }, (_, i) => ({ ...later, refused: i < 1 })),
    ...Array.from({ length: 12 }, () => ({ ...later, reviewer: 'c' })),
    { ...review, whose: 'threads' },
    { ...review, at: '2028-01-20T18:00:00Z' },
  ];
  assert.deepEqual(lines(reviewers(rows, now)), [
    '| Reviewer | First reviews | Refused | Later reviews | Refused |',
    '| a | 10 | 30% (3 of 10) | 9 | 1 of 9 |',
    '| b | 1 | 1 of 1 | 0 | – |',
    '| c | 0 | – | 12 | 0% (0 of 12) |',
  ]);
});

test('the reviewers have other first reviews than the writers', () => {
  const rows: Json[] = Array.from({ length: 40 }, (_, i) => ({
    ...review,
    key: i % 30,
    first: i % 3 > 0,
    writer: 'uvw'[i % 3],
    reviewer: 'abcd'[i % 4],
    at: i % 7 ? at : '2028-01-01T00:00:00Z',
  }));
  // One name is missing, or a later copy of the same review says otherwise.
  rows.push({ ...rows[1], key: 50, writer: '' }, { ...rows[1], key: 51, reviewer: '' });
  rows.push({ ...rows[1], key: 52, first: false }, { ...rows[1], key: 52, first: true });
  const sum = (found: string[]) => found.reduce((total, one) => total + Number(one), 0);
  const ofReviewers = lines(reviewers(rows, now)).slice(1);
  const ofWriters = lines(writers(rows, now)).slice(1).join();
  const counted = sum(ofReviewers.map((line) => line.split(' | ')[1] ?? ''));
  assert.ok(counted > 0);
  assert.equal(counted, sum([...ofWriters.matchAll(/of (\d+)/g)].map((one) => one[1] ?? '')));
});

test('a review that lacks a name, its kind or its answer is counted for nobody and not reported', () => {
  const rows = [
    review,
    { ...review, reviewer: ' ' },
    { ...review, writer: '' },
    { ...review, first: undefined },
    { ...review, refused: 'no' },
    { ...review, at: 'bad' },
  ];
  const html = reviewers(rows, now);
  assert.match(html, /Not known: 5 of 6 review rows were left out/);
  assert.deepEqual(lines(html).slice(1), ['| a | 1 | 0 of 1 | 0 | – |']);
  assert.match(reviewers([], now), /Not known: the record has no review rows/);
});
