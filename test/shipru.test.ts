import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, shareDays } from '../src/shipru.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const record = (rows: Record<string, unknown>[]) => ({ generated_utc: at, cadence_minutes: 30, rows });

const writer = { table: 'model', model: 'alpha', role: 'writer', sessions: 50, landed: 14, ended: 27, minutes: 126 };

test('a writer entirely on a plan never looks free', () => {
  const html = page(record([{ ...writer, sessions: 734, unknown_cost: 734, usd: 0 }]), '', '', now);
  assert.match(html, /<td>on a plan<\/td>/);
  assert.doesNotMatch(html, /\$0\.00/);
});

test('a partial cost keeps the cents and says how many sessions are missing', () => {
  const html = page(record([{ ...writer, unknown_cost: 5, usd: 10.77 }]), '', '', now);
  assert.ok(html.includes('<td>14 of 27 finished</td><td>3</td><td>$10.77, 5 of 50 sessions not known</td>'));
});

test('a zero subtotal does not hide partially known costs as a plan', () => {
  const html = page(record([{ ...writer, unknown_cost: 5, usd: 0 }]), '', '', now);
  assert.ok(html.includes('<td>$0.00, 5 of 50 sessions not known</td>'));
});

test('a reviewer has no landed count and missing dollars stay unknown', () => {
  const html = page(record([{ ...writer, role: 'reviewer', unknown_cost: 0 }]), '', '', now);
  assert.ok(html.includes('<td>reviewer</td><td>50</td><td>–</td><td>3</td><td>not known</td>'));
});

test('missing model fields stay unknown and zero sessions have no average', () => {
  const html = page(
    record([
      { table: 'model', role: 'writer', sessions: 1, landed: 0, usd: 0 },
      { ...writer, sessions: 0, landed: 0, ended: 0, minutes: 0, unknown_cost: 0, usd: 0 },
    ]),
    '',
    '',
    now,
  );
  assert.ok(html.includes('<td>1</td><td>not known</td><td>not known</td><td>not known</td>'));
  assert.ok(html.includes('<td>0 of 0 finished</td><td>–</td><td>$0.00</td>'));
});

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
  assert.match(html, /<p>No model has run yet\.<\/p>/);
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>No comparison yet\.<\/p>/s);
});

test('a record that cannot be used reads Not known in the comparison section', () => {
  const html = page({}, '', '', now);
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
});

const today = { day: '2026-12-28', author: 30, merged: 75 };
const earlier = { day: '2026-12-26', author: 2, merged: 3 };
const ledger = (rows: Record<string, unknown>[]) => ({ generated_utc: at, rows });
const shown = (share: Record<string, unknown>, clock = now) =>
  page({ generated_utc: clock.toISOString(), rows: [] }, 'current work', '', clock, shareDays(share, clock));

test('after UTC midnight the first Pacific day still supplies the tile and ledger order is preserved', () => {
  const clock = new Date('2026-12-29T00:05:00Z');
  const html = shown({ generated_utc: clock.toISOString(), rows: [today, earlier] }, clock);
  assert.match(html, /<b>40%<\/b><span>Share of merged changes today<\/span><small>30 of 75<\/small>/);
  assert.match(
    html,
    /current work<h2>Share of merged changes, day by day<\/h2>.*2026-12-28.*40%.*2026-12-26.*67%.*<h2>Models/s,
  );
});

test('at three hours a prior Pacific day stays in history without supplying today’s tile', () => {
  const html = shown({ ...ledger([earlier]), generated_utc: '2026-12-28T15:00:00Z' });
  assert.match(html, /<b>Not known: no row for today yet<\/b>/);
  assert.match(html, /2026-12-26.*67%/);
});

test('a day without merges has no percentage in either place', () => {
  const html = shown(ledger([{ ...today, author: 0, merged: 0 }]));
  assert.match(html, /<b>nothing merged<\/b>/);
  assert.match(html, /<td>nothing merged<\/td>/);
});

test('missing, stale or malformed shares hide both figures without hiding Shipru work', () => {
  for (const share of [
    {},
    { ...ledger([today]), generated_utc: '2026-12-28T14:00:00Z' },
    { ...ledger([today]), generated_utc: `${at}\0junk` },
    ledger([]),
    ledger([today, { ...earlier, day: '<bad>' }]),
    ledger([today, { ...earlier, author: 4 }]),
    ledger([today, { ...earlier, merged: 3.5 }]),
    ledger([today, { ...earlier, author: -1 }]),
    ledger([today, { day: earlier.day, merged: 3 }]),
  ]) {
    const html = shown(share);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today/);
    assert.match(html, /Shipru landed 0.*current work.*day by day<\/h2>.*<p>Not known: .+?<\/p>.*<h2>Models/s);
    assert.doesNotMatch(html, /30 of 75|40%|bad&gt;/);
  }
});
