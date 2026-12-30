import assert from 'node:assert/strict';
import { test } from 'node:test';
import { current, ended, plans } from '../src/cycle.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = '2026-12-28T17:50:00Z';
const row = (item: string, more: Record<string, unknown> = {}) => ({
  table: 'cycle',
  milestone: '7-day plan 2026-12-28',
  starts: '2026-12-28T16:00:00Z',
  due: '2027-01-03',
  item,
  title: item,
  url: `https://github.com/o/r/issues/${item.split('#')[1]}`,
  track: 'plans#1',
  state: 'open',
  closed_at: null,
  added: false,
  ...more,
});
const MAX = 2 * 3_600_000;
const read = (...rows: unknown[]) => plans({ generated_utc: at, rows }, now, MAX);

test("a record the ledger's contract doesn't allow is not known as a whole, never scored in part", () => {
  const bad: [string, unknown[]][] = [
    ['a bare date as a start', [row('a#1'), row('a#2', { starts: '2026-12-28' })]],
    ['an impossible date', [row('a#1', { due: '2027-02-30' })]],
    ['a due time instead of a day', [row('a#1', { due: '2027-01-03T07:59:59Z' })]],
    ['an impossible start', [row('a#1', { starts: '2026-02-30T16:00:00Z' })]],
    ['a missing start', [row('a#1'), row('a#2', { starts: undefined })]],
    ['a blank milestone', [row('a#1', { milestone: '   ' })]],
    ['the same item twice', [row('a#1'), row('a#1', { url: row('a#2').url })]],
    ['the same issue under two names', [row('a#1'), row('b#1', { url: row('a#1').url })]],
    ['one milestone with two starts', [row('a#1'), row('a#2', { starts: '2026-12-28T17:00:00Z' })]],
    ['two milestones with one start', [row('a#1'), row('a#2', { milestone: 'other' })]],
    ['finished with no close time', [row('a#1', { state: 'finished' })]],
    ['closed after the record was written', [row('a#1', { state: 'finished', closed_at: '2026-12-28T17:59:00Z' })]],
    ['an unknown state', [row('a#1', { state: 'done' })]],
    ['a blank track', [row('a#1', { track: ' ' })]],
    ['hour 24', [row('a#1', { starts: '2026-12-28T24:00:00Z' })]],
    ['a time without seconds', [row('a#1', { starts: '2026-12-28T16:00Z' })]],
    ['a row that is not an object', [row('a#1'), null]],
    ['a row of another table', [row('a#1'), { table: 'track' }]],
    ['a link that is not a string', [row('a#1', { url: 5 })]],
    ['a link with no host', [row('a#1', { url: 'https://' })]],
    ['one issue twice, once with a fragment', [row('a#1'), row('b#1', { url: `${row('a#1').url}#x` })]],
  ];
  assert.ok(plans({ rows: [row('a#1')] }, now, MAX).problem, 'no time it was written');
  for (const old of ['2026-12-01', '2026-12-28T10:00:00Z'])
    assert.equal(
      plans({ generated_utc: old, rows: [row('a#1')] }, now, MAX).problem,
      "The week's plan record is missing or not current.",
      'a stale record gets the fixed reason, never its own time',
    );
  assert.ok(plans({ generated_utc: '2026-12-29T08:00:00Z', rows: [row('a#1')] }, now, MAX).problem);
  for (const [why, rows] of bad) {
    const found = read(...rows);
    assert.ok(found.problem, why);
    assert.equal(found.plans.length, 0, why);
    assert.doesNotMatch(found.problem ?? '', /a#|b#|other|7-day/, `${why}: the reason repeats a value from the record`);
  }
});

test('the plan in force is the newest started one, and next week made early waits for its start', () => {
  const found = read(
    row('a#1', { milestone: 'last', starts: '2026-12-21T16:00:00Z', due: '2026-12-27' }),
    row('a#2'),
    row('a#3', { milestone: 'next', starts: '2027-01-04T16:00:00Z', due: '2027-01-10' }),
  );
  assert.equal(found.problem, undefined);
  const { plan, previous } = current(found, now);
  assert.equal(plan?.name, '7-day plan 2026-12-28');
  assert.equal(previous?.name, 'last');
});

test('a plan ends only when its due day is over in Pacific time, not at UTC midnight', () => {
  const plan = { name: 'p', starts: Date.parse('2026-12-28T16:00:00Z'), due: '2027-01-03', entries: [] };
  // UTC midnight after the due day is still 4 PM on the due day in Los Angeles.
  assert.equal(ended(plan, new Date('2027-01-04T00:00:00Z')), false);
  assert.equal(ended(plan, new Date('2027-01-04T07:59:59Z')), false);
  assert.equal(ended(plan, new Date('2027-01-04T08:00:00Z')), true);
});
