import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, shareDays } from '../src/shipru.ts';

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

const today = { day: '2026-12-28', author: 30, merged: 75 };
const previous = { day: '2026-12-27', author: 2, merged: 3 };

test('the evening share still uses the Pacific day after UTC midnight and keeps ledger order', () => {
  const evening = new Date('2026-12-29T00:05:00Z');
  const share = shareDays({ generated_utc: evening.toISOString(), rows: [today, previous] }, evening);
  const html = page({ generated_utc: evening.toISOString(), rows: [] }, '', '', evening, share);
  assert.match(html, /<b>40%<\/b><span>Share of merged changes today<\/span><small>30 of 75<\/small>/);
  assert.match(
    html,
    /Work in flight.*Share of merged changes, day by day.*2026-12-28.*40%.*2026-12-27.*67%.*<h2>Models/s,
  );
});

test('yesterday’s share stays in the table without standing in for today', () => {
  const html = page(record([]), '', '', now, shareDays(record([previous]), now));
  assert.match(html, /Not known: no row for today yet/);
  assert.match(html, /2026-12-27.*67%/);
});

test('zero merges show nothing merged instead of a percentage', () => {
  const share = shareDays(record([{ ...today, merged: 0, author: 0 }]), now);
  const html = page(record([]), '', '', now, share);
  assert.match(html, /<b>nothing merged<\/b>/);
  assert.match(html, /<td>nothing merged<\/td>/);
});

test('a missing, stale or malformed share hides both figures without hiding Shipru work', () => {
  for (const found of [
    {},
    { generated_utc: '2026-12-28T14:00:00Z', rows: [today] },
    record([today, { ...previous, day: '<script>' }]),
    record([today, { ...previous, author: 4 }]),
    record([today, { ...previous, author: -1 }]),
    record([today, { ...previous, merged: 3.5 }]),
    record([today, { day: previous.day, merged: 3 }]),
  ]) {
    const html = page(record([]), 'active work', '', now, shareDays(found, now));
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today/);
    assert.match(html, /active work.*Share of merged changes, day by day.*<p>Not known: .+?<\/p>.*<h2>Models/s);
    assert.match(html, /No model ran today/);
    assert.doesNotMatch(html, /40%|<script>/);
  }
});
