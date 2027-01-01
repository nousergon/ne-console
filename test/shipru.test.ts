import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, shareDays } from '../src/shipru.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const record = (rows: Record<string, unknown>[]) => ({ generated_utc: at, cadence_minutes: 30, rows });

const writer = { table: 'model', model: 'alpha', role: 'writer', sessions: 20, landed: 3, ended: 4, minutes: 56 };

test('a writer entirely on a plan never looks free', () => {
  const html = page(record([{ ...writer, sessions: 8, unknown_cost: 8, usd: 0 }]), '', '', now);
  assert.match(html, /<td>on a plan<\/td>/);
  assert.doesNotMatch(html, /\$0\.00/);
});

test('a partial cost keeps the cents and says how many sessions are missing', () => {
  const html = page(record([{ ...writer, unknown_cost: 2, usd: 1.5 }]), '', '', now);
  assert.ok(html.includes('<td>3 of 4 finished</td><td>3</td><td>$1.50, 2 of 20 sessions not known</td>'));
});

test('a zero subtotal does not hide partially known costs as a plan', () => {
  const html = page(record([{ ...writer, unknown_cost: 2, usd: 0 }]), '', '', now);
  assert.ok(html.includes('<td>$0.00, 2 of 20 sessions not known</td>'));
});

test('a reviewer has no landed count and missing dollars stay unknown', () => {
  const html = page(record([{ ...writer, role: 'reviewer', unknown_cost: 0 }]), '', '', now);
  assert.ok(html.includes('<td>reviewer</td><td>20</td><td>–</td><td>3</td><td>not known</td>'));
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
    /current work.*<h2>Share of merged changes, day by day<\/h2>.*2026-12-28.*40%.*2026-12-26.*67%.*<h2>Models/s,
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

const stop = { table: 'issue', stage: 'stopped', item: 'a#1', ended: at, why: 'turned_down' };

test('a completed stop needs no action and cannot turn the row or tile red', () => {
  const html = page(record([{ ...stop, issue_state: 'completed' }]), '', '', now);
  assert.ok(html.includes('1 needs nobody: 1 other.</p><p>None needs anyone.</p>'));
  assert.ok(html.includes('background:#d7f5dd"><b>0</b><span>Stopped, last 24 hours</span><small>1 more needs nobody'));
  assert.match(html, /1 of 1 finished issues stopped/);
});

test('only the four stops needing someone appear below the count of the other 37', () => {
  const older = '2026-12-28T12:00:00Z';
  const html = page(
    record([
      ...Array.from({ length: 17 }, (_, i) => ({ ...stop, item: `u#${i}`, why: 'unready' })),
      ...Array.from({ length: 14 }, (_, i) => ({ ...stop, item: `w#${i}`, stage: 'withdrawn', drafts: 1 })),
      ...Array.from({ length: 5 }, (_, i) => ({ ...stop, item: `t#${i}`, why: 'taken_over' })),
      { ...stop, item: 'a#5', issue_state: 'not_planned' },
      { ...stop, item: 'a#4', issue_state: 'unexpected', ended: older },
      { ...stop, item: 'a#3', why: 'new_code' },
      { ...stop, item: 'a#3', ended: older, why: 'taken_over' },
      { ...stop, item: 'a#2', issue_state: 'open' },
      { ...stop, item: 'a#2', taken: '2026-12-28T10:00:00Z', ended: older, why: 'unready' },
      { ...stop, taken: '2026-12-28T16:00:00Z' },
      { ...stop, taken: '2026-12-28T10:00:00Z', ended: older, why: 'unready' },
    ]),
    '',
    '',
    now,
  );
  assert.ok(html.includes('<b>4</b><span>Stopped, last 24 hours</span><small>37 more need nobody</small>'));
  assert.match(html, /0 waiting, 4 stopped\./);
  const daily = html.slice(html.indexOf('<h2>Stopped in'), html.indexOf('<h2>Why issues stopped'));
  assert.ok(
    daily.includes(
      '37 need nobody: 17 start label taken off, 14 withdrawn after a draft, 5 taken over by a person, 1 other.</p><table>',
    ),
  );
  assert.equal(daily.match(/<tr>/g)?.length, 5); // Header and four stops.
  assert.match(daily, /background:#fdd8d8">a#3<.*a#2<.*a#1<.*a#4</s);
  assert.ok(
    daily.includes('The review refused it twice. The lead of its track writes a smaller or a different issue.'),
  );
});

test('weekly causes rank by issue count and show the newest stop regardless of record order', () => {
  const html = page(
    record([
      { ...stop, item: 'a#3', why: { issue: 'no_acceptance' } },
      { ...stop, item: 'a#2', ended: '2026-12-22T18:00:00Z' },
      stop,
      { ...stop, item: 'a#4', ended: '2026-12-21T17:59:59Z' },
      { ...stop, item: 'a#5', ended: '2026-12-28T18:00:01Z' },
      { ...stop, item: 'a#6', stage: 'withdrawn', drafts: 1 },
      { ...stop, item: 'a#7', table: 'pull' },
    ]),
    '',
    '',
    now,
  );
  const week = html.slice(html.indexOf('<h2>Why issues stopped, last 7 days</h2>'), html.indexOf('<h2>Work in flight'));
  assert.match(week, /3 of 3 finished issues stopped/);
  assert.match(
    week,
    /<td>the review refused it too often<\/td><td>2<\/td><td>a#1<\/td>.*<td>the issue&#39;s text: no acceptance<\/td><td>1<\/td><td>a#3<\/td>/s,
  );
});

test('a later landing replaces a stop even when the earlier try is listed last', () => {
  const html = page(
    record([
      { ...stop, stage: 'landed', taken: '2026-12-28T17:00:00Z' },
      { ...stop, taken: '2026-12-26T10:00:00Z', ended: '2026-12-26T11:00:00Z' },
    ]),
    '',
    '',
    now,
  );
  assert.match(html, /0 of 1 finished issues stopped/);
  assert.match(html, /Nothing stopped in the last 7 days\./);
});

test('daily stops name issue text problems and keep the next step for known codes', () => {
  const html = page(
    record([
      { ...stop, why: { issue: 'no_acceptance' } },
      { ...stop, item: 'a#2', why: 'no_agent' },
    ]),
    '',
    '',
    now,
  );
  const daily = html.slice(0, html.indexOf('<h2>Why issues stopped'));
  assert.ok(daily.includes('<td>the issue&#39;s text: no acceptance</td>'));
  assert.ok(daily.includes('The issue&#39;s text has to be repaired, then it is marked ready again.'));
  assert.ok(daily.includes('<td>no model was free</td><td>No model was free to take it.'));
});

test('missing and unreadable causes stay distinct from unfamiliar codes', () => {
  const html = page(
    record([
      { ...stop, why: undefined },
      { ...stop, item: 'a#2', why: { issue: 1 } },
      { ...stop, item: 'a#3', why: 'new_code' },
    ]),
    '',
    '',
    now,
  );
  assert.ok(html.includes('background:#fdd8d8">a#1</td>'));
  assert.ok(html.includes('<td>new code</td><td>Not known for &#34;new code&#34;'));
  for (const why of ['not recorded', 'not readable', 'new code']) {
    assert.ok(html.includes(`<td>${why}</td><td>1</td>`));
  }
});

test('a stale record cannot report zero weekly stops', () => {
  const html = page({ ...record([stop]), generated_utc: '2026-12-27T18:00:00Z' }, '', '', now);
  assert.ok(html.includes('<h2>Why issues stopped, last 7 days</h2><p>Not known: see the reason above.</p>'));
});

test('an unreadable finish time or missing item cannot give a partial weekly count', () => {
  for (const bad of [{ ended: undefined }, { ended: '2026-12-28' }, { item: '' }]) {
    const html = page(record([stop, { ...stop, item: 'a#2', ...bad }]), '', '', now);
    assert.match(html, /Why issues stopped, last 7 days<\/h2><p>Not known: a finished issue/);
    assert.doesNotMatch(html, /finished issues stopped/);
  }
});
