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

test('the share tile and table show whole percents and days newest first', () => {
  const share = {
    generated_utc: at,
    rows: [
      { day: '2026-12-27', merged: 50, author: 10 },
      { day: '2026-12-28', merged: 75, author: 30 },
      { day: '2026-12-26', merged: 0, author: 0 },
    ],
  };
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

test('a missing or four-hour-old share record reads Not known while the rest of the page stays', () => {
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  const share = {
    generated_utc: old,
    rows: [{ day: '2026-12-28', merged: 75, author: 30 }],
  };
  for (const found of [{}, share]) {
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

test('the share record is judged by generated_utc, not valid_until, ran_at or cadence', () => {
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  const future = new Date(now.getTime() + 6 * 3_600_000).toISOString();
  const recent = new Date(now.getTime() - 60_000).toISOString();
  const rows = [{ day: '2026-12-28', merged: 75, author: 30 }];
  for (const found of [
    { generated_utc: old, valid_until: future, rows },
    { ran_at: recent, cadence_minutes: 30, rows },
    { generated_utc: old, cadence_minutes: 1440, rows },
  ]) {
    const html = page(record([]), '', '', found, now);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
    assert.match(html, /<h2>Share of merged changes, day by day<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
  }
});

test('share rows with no days, a malformed or repeated day, or an invalid count read Not known', () => {
  const base = { generated_utc: at };
  for (const rows of [
    [],
    [{ day: 'not-a-day', merged: 1, author: 1 }],
    [{ day: '2026-02-30', merged: 1, author: 1 }],
    [
      { day: '2026-12-28', merged: 75, author: 30 },
      { day: '2026-12-28', merged: 50, author: 10 },
    ],
    [{ day: '2026-12-28', merged: 75 }],
    [{ day: '2026-12-28', author: 30 }],
    [{ day: '2026-12-28', merged: 75, author: 80 }],
    [{ day: '2026-12-28', merged: 75, author: -1 }],
    [{ day: '2026-12-28', merged: 75, author: 30.5 }],
  ]) {
    const html = page(record([]), '', '', { ...base, rows }, now);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
    assert.match(html, /<h2>Share of merged changes, day by day<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
    assert.doesNotMatch(html, /0 of 75|nothing merged/);
  }
});
