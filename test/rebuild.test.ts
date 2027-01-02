import assert from 'node:assert/strict';
import { test } from 'node:test';
import { section } from '../src/rebuild.ts';

const now = new Date('2026-03-05T02:00:00Z');
const written = '2026-03-05T01:00:00Z';
const step = (day: string, name: string, same: number, more: Record<string, unknown> = {}) => ({
  day,
  step: name,
  same,
  differences_count: same ? 0 : 1,
  reason: same ? null : 'weights differ',
  ...more,
});
const evening = (rows: unknown[]) => ({ generated_utc: written, rows });
const scores = (rows: unknown[], ran_at = written) => ({ ran_at, cadence_minutes: 1440, rows });
const none = { rows: [] };

test('a difference ends the days in a row and is listed with its step', () => {
  const rows = ['2026-03-02', '2026-03-03', '2026-03-04'].flatMap((day) => [
    step(day, 'chain', day === '2026-03-02' ? 0 : 1),
    step(day, 'hard-risk', 1),
  ]);
  const page = section({ evening: evening(rows), scores: none }, now);
  assert.match(page, /2 of 20 days/);
  assert.equal(page.match(/<tr><td>2026-03/g)?.length, 1);
  assert.match(page, /<tr><td>2026-03-02<\/td><td>chain<\/td>/);
});

test('a later run that agrees does not hide the evening run that differed', () => {
  const rows = [
    step('2026-03-03', 'chain', 0),
    step('2026-03-04', 'chain', 1),
    step('2026-03-03', 'chain', 1, { rerun_of: 'first-run' }),
  ];
  const page = section({ evening: evening(rows), scores: none }, now);
  assert.match(page, /1 of 20 days/);
  assert.match(page, /<tr><td>2026-03-03<\/td><td>chain<\/td>/);
  assert.match(page, /run again since, the same/);
});

test('a missing benchmark reads as not known, never 0%', () => {
  const day = { day: '2026-03-04', worth: 1000000, holdings: 5, total: 0.0123 };
  const page = section({ evening: evening([]), scores: scores([day]) }, now);
  assert.match(page, /\$1,000,000/);
  assert.match(page, /1\.23%/);
  assert.match(page, /<b>5<\/b>/);
  assert.match(page, /<b>not known<\/b><span>The market since the start/);
  assert.doesNotMatch(page, /\b0(\.0+)?%/);
});

test('an old record of the book shows its reason and no worth, and the evening still shows', () => {
  const day = { day: '2026-03-04', worth: 1000000, holdings: 5, total: 0.0123 };
  const page = section(
    { evening: evening([step('2026-03-04', 'chain', 1)]), scores: scores([day], '2026-03-01T01:00:00Z') },
    now,
  );
  assert.match(page, /record of its book is out of date/);
  assert.doesNotMatch(page, /1,000,000/);
  assert.match(page, /1 of 20 days/);
});

test('stocks named without what they made so far read as not known, never as no stock', () => {
  const rows = [
    { day: '2026-03-04', worth: 1000000, holdings: 2 },
    { day: '2026-03-04', stock: 'AAA', made: 5 },
    { day: '2026-03-04', stock: 'BBB', made: 7 },
  ];
  const page = section({ evening: evening([]), scores: scores(rows) }, now);
  assert.match(page, /What 2 of its 2 stocks made so far is not known/);
  assert.doesNotMatch(page, /names no stock/);
});
