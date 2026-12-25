import assert from 'node:assert/strict';
import { test } from 'node:test';
import { top } from '../src/blocks.ts';
import { page as crucible } from '../src/crucible.ts';
import { block } from '../src/faults.ts';
import { page as platform } from '../src/platform.ts';
import { closes, page as praxis } from '../src/praxis.ts';

const now = new Date('2026-12-24T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const tone = (html: string) => /<p class="verdict" style="background:([^"]+)"/.exec(html)?.[1];
const GOOD = '#d7f5dd';
const BAD = '#fdd8d8';
const ok = (id: string) => ({
  id,
  found: { status: 'ok', ran_at: recent, cadence_minutes: 15, summary: '1 units read' },
});
const box = (units: unknown[], checks: { id: string; found: Record<string, unknown> }[], usedPct: number) =>
  platform(
    {
      units: units as never,
      unitsAt: recent,
      diskRecord: { generated_utc: recent, disk: { total_used_bytes: usedPct, capacity_bytes: 100 } },
      checks,
      faults: {
        rows: { generated_utc: recent, rows: [] },
        check: { status: 'ok', ran_at: recent, cadence_minutes: 60 },
      },
    },
    '',
    now,
  );

test('a known failure is never hidden by a signal that cannot be told', () => {
  const unit = { unit: 'a.service', kind: 'service', active_state: 'active' };
  // The units scan is partial, yet the disk is past its limit: the page is bad, and says why.
  const full = box([unit], [{ id: 'box-units', found: { status: 'unknown', ran_at: recent } }], 95);
  assert.equal(tone(full), BAD);
  assert.match(full, /disk 95% full/);
  // Units, disk and alerts are fine, but another box check is not ok: never green.
  const checkDown = box(
    [unit],
    [
      ok('box-units'),
      ok('alert-delivery'),
      { id: 'box-size', found: { status: 'attention', ran_at: recent, cadence_minutes: 1440, label: 'Box size' } },
    ],
    40,
  );
  assert.notEqual(tone(checkDown), GOOD);
  assert.match(checkDown, /not ok: Box size/);
});

test('a broker check of this session that disagrees is bad even beside an old performance record', () => {
  const html = crucible(
    {
      perf: { generated_at: '2026-11-01T00:00:00Z' },
      orders: { trading_day: '2026-12-23', calendar_date: '2026-12-24', summary: { n_orders: 2, n_filled: 2 } },
      book: { trading_day: '2026-12-23', session_date: '2026-12-24', rows: [] },
      reconciliations: [{ trading_day: '2026-12-24', clean: false }],
      champions: [],
      problems: [],
    } as never,
    '',
    now,
  );
  assert.equal(tone(html), BAD);
});

test('a day with no orders and a clean broker check is not marked as failed trading', () => {
  const html = crucible(
    {
      perf: { generated_at: recent },
      orders: { trading_day: '2026-12-23', calendar_date: '2026-12-24', summary: { n_orders: 0, n_filled: 0 } },
      book: { trading_day: '2026-12-23', session_date: '2026-12-24', rows: [] },
      reconciliations: [{ trading_day: '2026-12-24', clean: true }],
      champions: [],
      problems: [],
    } as never,
    '',
    now,
  );
  assert.notEqual(tone(html), BAD);
  assert.match(html, /books agree/);
});

test("Praxis judges the floor on the last finished day, not on today's first hours", () => {
  const rows = [
    { table: 'day', day: '2026-12-23', landed: 40 },
    { table: 'day', day: '2026-12-24', landed: 1 },
  ];
  const html = praxis({ praxis: { generated_utc: recent, cadence_minutes: 30, rows }, shipru: {} } as never, '', now);
  assert.notEqual(tone(html), BAD);
  // A Praxis day runs 7 PM to 7 PM Pacific and is named by its start, in winter and in summer time.
  assert.equal(new Date(closes('2026-12-24')).toISOString(), '2026-12-26T03:00:00.000Z');
  assert.equal(new Date(closes('2026-07-01')).toISOString(), '2026-07-03T02:00:00.000Z');
});

test("a table is never judged by another run's verdict", async () => {
  const { record, problem } = await import('../src/record.ts');
  const files: Record<string, unknown> = {
    'c/latest.json': { status: 'ok', ran_at: recent, valid_until: new Date(now.getTime() + 3_600_000).toISOString() },
    // A later run wrote its rows and died before its own verdict.
    'c/rows.json': { generated_utc: new Date(Date.parse(recent) + 120_000).toISOString(), rows: [] },
  };
  const s3 = { list: async () => [], get: async (key: string) => JSON.stringify(files[key]) };
  const found = await record(s3, 'c/', 'list of asks');
  assert.ok(problem(found, now, 'list of asks'));
});

test('a number that is wrong or missing always reaches the verdict, by name', () => {
  const bad = top('All fine.', 'good', [
    { label: 'Largest holding', value: '30%', tone: 'bad' },
    { label: 'Picks', value: '5', tone: 'good' },
  ]);
  assert.equal(tone(bad), BAD);
  assert.match(bad, /Not ok: largest holding/);
  // A tile told it is good but holding no number is not known, and so is the page.
  const empty = top('All fine.', 'good', [{ label: 'Spent', value: '–', tone: 'good' }]);
  assert.notEqual(tone(empty), GOOD);
  assert.match(empty, /Not known: spent/);
});

test('a check that is not ok turns the verdict red and is named, even when every number is fine', () => {
  const html = top('Gen is answering.', 'good', [{ label: 'Answering', value: 'yes', tone: 'good' }], {
    signals: [['Gen deploy', 'bad']],
  });
  assert.equal(tone(html), BAD);
  assert.match(html, /Not ok: gen deploy/);
  // A record that is not current is never green, and says so.
  const stale = top('All fine.', 'good', [], { problems: ['The Shipru record is out of date.'] });
  assert.notEqual(tone(stale), GOOD);
  assert.match(stale, /out of date/);
});

test('a figure with half its number missing is not known', () => {
  assert.notEqual(
    tone(top('Feeds fine.', 'good', [{ label: 'Feeds connected', value: '12 of –', tone: 'good' }])),
    GOOD,
  );
});

test('a known negative number is a number, not a missing one', () => {
  assert.equal(
    tone(top('Behind this month.', 'good', [{ label: 'This month', value: '-1.2 pts', tone: 'plain' }])),
    GOOD,
  );
});

test('an open-faults table the alert load did not vouch for is never read as no faults', () => {
  const at = { generated_utc: recent, rows: [] };
  // The load says it failed: the empty table says nothing about faults.
  const failed = block({ rows: at, check: { status: 'error', ran_at: recent, cadence_minutes: 60 } }, now);
  assert.equal(failed.tone, 'unknown');
  assert.doesNotMatch(failed.html, /No fault is open/);
  // The table is old: a run that could not read faults wrote nothing, so the file only aged.
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  assert.equal(
    block({ rows: { generated_utc: old, rows: [] }, check: { status: 'ok', ran_at: recent, cadence_minutes: 60 } }, now)
      .tone,
    'unknown',
  );
  // A fault with no treatment is bad, and named.
  const loose = block(
    {
      rows: {
        generated_utc: recent,
        rows: [{ component: 'x', condition: 'y failed', treatment: 'unrouted', age_hours: 200 }],
      },
      check: { status: 'ok', ran_at: recent, cadence_minutes: 60 },
    },
    now,
  );
  assert.equal(loose.tone, 'bad');
  assert.match(loose.html, /No treatment yet/);
  assert.match(loose.html, /8 days/);
});
