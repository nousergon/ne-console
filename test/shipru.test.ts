import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/shipru.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const record = (rows: Record<string, unknown>[]) => ({ generated_utc: at, cadence_minutes: 30, rows });

test('compared models are ordered by solved then fewest minutes, with dollars and on a plan', () => {
  const html = page(
    record([
      {
        table: 'compare',
        key: 'codex',
        agent: 'codex',
        model: 'codex default',
        solved: 9,
        of: 14,
        minutes: 40,
        usd: 0,
        unknown_cost: 9,
      },
      {
        table: 'compare',
        key: 'alpha',
        agent: 'alpha',
        model: 'alpha',
        solved: 9,
        of: 14,
        minutes: 30,
        usd: 12,
        unknown_cost: 0,
      },
      {
        table: 'compare',
        key: 'beta',
        agent: 'beta',
        model: 'beta',
        solved: 4,
        of: 14,
        minutes: 10,
        usd: 3,
        unknown_cost: 0,
      },
    ]),
    '',
    '',
    now,
  );
  const section = html.slice(html.indexOf('<h2>Which model solves most</h2>'));
  assert.match(
    section,
    /Every night each model tries issues that were solved before\. A task counts as solved when the tests of the real change pass\./,
  );
  assert.match(section, /9 of 14/);
  assert.match(section, /\$12/);
  assert.match(section, /on a plan/);
  const place = (model: string) => section.indexOf(`<td>${model}</td>`);
  assert.ok(place('alpha') < place('codex default') && place('codex default') < place('beta'));
});

test('a record without comparison rows reads No comparison yet.', () => {
  const html = page(record([{ table: 'issue', item: 'a#1', stage: 'landed', ended: at }]), '', '', now);
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>No comparison yet\.<\/p>/s);
});

test('a record that cannot be used reads Not known in the comparison section', () => {
  const html = page({}, '', '', now);
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
});

const shareDay = (offset: number) =>
  new Date(Date.parse('2026-12-28T00:00:00Z') - offset * 86_400_000).toISOString().slice(0, 10);
const shareRecord = (
  overrides: Record<string, { merged: number; author: number }> = {},
  generated = at,
  rows: Record<string, unknown>[] = Array.from({ length: 14 }, (_, offset) => {
    const day = shareDay(offset);
    return { day, ...(overrides[day] ?? { merged: 0, author: 0 }) };
  }),
) => ({ generated_utc: generated, rows });

test('the share tile and table show whole percents and days newest first', () => {
  const share = shareRecord({
    '2026-12-28': { merged: 75, author: 30 },
    '2026-12-27': { merged: 50, author: 10 },
  });
  const html = page(record([]), '', '', share, now);
  assert.match(html, /<b>40%<\/b><span>Share of merged changes today<\/span><small>30 of 75<\/small>/);
  const section = html.slice(html.indexOf('<h2>Share of merged changes, day by day</h2>'));
  assert.match(
    section,
    /Without the changes that only follow a release, and without the plan(?:'|&#39;)s own repository\./,
  );
  const day28 = section.indexOf('<td>2026-12-28</td>');
  const day27 = section.indexOf('<td>2026-12-27</td>');
  const day26 = section.indexOf('<td>2026-12-26</td>');
  assert.ok(day28 > 0 && day28 < day27 && day27 < day26);
  assert.match(section, /<td>30<\/td><td>75<\/td><td>40%<\/td>/);
  assert.match(section, /<td>10<\/td><td>50<\/td><td>20%<\/td>/);
  assert.match(section, /<td>0<\/td><td>0<\/td><td>nothing merged<\/td>/);
});

test('a day with nothing merged shows nothing merged in the tile', () => {
  const html = page(record([]), '', '', shareRecord(), now);
  assert.match(html, /<b>nothing merged<\/b><span>Share of merged changes today<\/span>/);
});

test('a missing or four-hour-old share record reads Not known while the rest of the page stays', () => {
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  for (const found of [{}, shareRecord({}, old)]) {
    const html = page(record([]), 'work here', 'components here', found, now);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
    assert.match(html, /<h2>Share of merged changes, day by day<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
    assert.match(html, /<h2>Stopped in the last 24 hours<\/h2>/);
    assert.match(html, /<h2>Work in flight<\/h2>work here/);
    assert.match(html, /<h2>Models<\/h2>/);
    assert.match(html, /<h2>Which model solves most<\/h2>/);
    assert.match(html, /components here/);
  }
});

test('the share record is judged by generated_utc alone, and malformed, partial or invalid rows are not used', () => {
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  const future = new Date(now.getTime() + 6 * 3_600_000).toISOString();
  const recent = new Date(now.getTime() - 60_000).toISOString();
  const rows = shareRecord().rows;
  const badRecords = [
    { generated_utc: old, valid_until: future, rows },
    { ran_at: recent, cadence_minutes: 30, rows },
    { generated_utc: '2026-12-28', rows },
    { generated_utc: '2026-02-30T18:00:00Z', rows },
    { generated_utc: future, rows },
    shareRecord({}, at, []),
    shareRecord({}, at, rows.slice(1)),
    shareRecord({}, at, rows.slice(0, 13)),
    shareRecord({}, at, [
      ...rows.slice(2),
      { day: '2026-12-28', merged: 75, author: 30 },
      { day: '2026-12-28', merged: 50, author: 10 },
    ]),
    shareRecord({}, at, [{ day: '2026-12-14', merged: 50, author: 10 }, ...rows.slice(0, 13)]),
    shareRecord({}, at, [{ day: '2026-02-30', merged: 50, author: 10 }, ...rows.slice(1)]),
    shareRecord({}, at, [{ day: '2026-12-28', merged: 75 }, ...rows.slice(1)]),
    shareRecord({}, at, [{ day: '2026-12-28', merged: 75, author: 80 }, ...rows.slice(1)]),
    shareRecord({}, at, [{ day: '2026-12-28', merged: 75, author: 30.5 }, ...rows.slice(1)]),
    shareRecord({}, at, [{ day: '2026-12-28', merged: 75, author: 1e308 }, ...rows.slice(1)]),
  ];
  for (const found of badRecords) {
    const html = page(record([]), '', '', found, now);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
    assert.match(html, /<h2>Share of merged changes, day by day<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
  }
});

test('a complete record from just before midnight keeps its history but does not claim the new day', () => {
  const late = new Date('2026-12-28T23:59:00Z').toISOString();
  const afterMidnight = new Date('2026-12-29T00:05:00Z');
  const share = shareRecord({ '2026-12-28': { merged: 75, author: 30 } }, late);
  const html = page(record([]), '', '', share, afterMidnight);
  assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
  const start = html.indexOf('<h2>Share of merged changes, day by day</h2>');
  const section = html.slice(start, html.indexOf('<h2>Models</h2>'));
  assert.match(section, /<td>2026-12-28<\/td><td>30<\/td><td>75<\/td><td>40%<\/td>/);
  assert.doesNotMatch(section, /<p>Not known: see the reason above\.<\/p>/);
});
