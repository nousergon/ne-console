import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finished } from '../src/finished.ts';
import { text } from '../src/text.ts';

const at = '2026-12-28T18:00:00Z';
const now = new Date(at);
const issue = { table: 'issue', item: 'a#1', stage: 'landed', ended: at, writer: 'a', usd: 2, unknown_cost: 0 };
const stopped = { ...issue, item: 'a#3', stage: 'stopped', usd: 5 };
const three = [issue, { ...issue, item: 'a#2' }, stopped];

const show = (rows: Record<string, unknown>[]) => text(finished(rows, now));
/** The table's rows, without its heads. */
const lines = (rows: Record<string, unknown>[]) =>
  show(rows)
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2);

test('the cost of work that did not land is not lost from the cost per landed change', () => {
  assert.deepEqual(lines(three), ['| a | 3 | 2 (67%) | $9.00 | $4.50 |']);
  assert.deepEqual(lines([stopped]), ['| a | 1 | 0 (0%) | $5.00 | none landed |']);
});

test('one part without a price never gives a cost per landed change, and the known cost stays', () => {
  assert.deepEqual(lines([...three, { ...issue, item: 'a#4', unknown_cost: 2 }]), [
    '| a | 4 | 3 (75%) | $11.00 | not known: 1 of 4 have a part without a price |',
  ]);
});

test('an issue tried again counts once for each writer, with the cost of every try', () => {
  const again = { ...issue, stage: 'stopped', usd: 3 };
  assert.deepEqual(lines([{ ...again, writer: 'b' }, again, issue, { ...issue, item: 'a#2' }]), [
    '| a | 2 | 2 (100%) | $7.00 | $3.50 |',
    '| b | 1 | 0 (0%) | $3.00 | none landed |',
  ]);
});

test('an unknown writer, time or cost is counted below and never in the table', () => {
  const bad = [
    { ...issue, writer: null },
    { ...issue, ended: 'bad' },
    { ...issue, ended: null },
    { ...issue, usd: undefined },
    { ...issue, usd: -1 },
    { ...issue, unknown_cost: undefined },
  ];
  const out = show([...three, ...bad]);
  assert.match(out, /\| a \| 3 \| 2 \(67%\) \| \$9\.00 \| \$4\.50 \|/);
  assert.match(out, /Left out: issues that ended without a known writer: 1; rows with an unreadable time or cost: 5\./);
});

test('a row without a writer does not hide that its time or cost is missing too', () => {
  const bare = { table: 'issue', stage: 'landed' };
  const out = show([
    { ...bare, item: 'a#1', ended: at },
    { ...bare, item: 'a#2' },
  ]);
  assert.match(out, /Left out: issues that ended without a known writer: 2; rows with an unreadable time or cost: 2\./);
});

test('open work and work that ended outside the week count nowhere', () => {
  const out = show([
    { ...issue, stage: 'drafting', ended: null },
    { ...issue, ended: '2026-12-21T17:59:59Z' },
    { ...issue, ended: '2026-12-28T18:00:01Z' },
  ]);
  assert.match(out, /No finished work to count in the last 7 days\./);
  assert.doesNotMatch(out, /Left out/);
  assert.match(show([{ ...issue, table: 'review' }]), /Not known: the record has no issue rows\./);
});
