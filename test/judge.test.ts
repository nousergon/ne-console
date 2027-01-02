import assert from 'node:assert/strict';
import { test } from 'node:test';
import { top } from '../src/blocks.ts';
import { page as costs } from '../src/costs.ts';
import { page as crucible } from '../src/crucible.ts';
import { block } from '../src/faults.ts';
import { closes } from '../src/overnight.ts';
import { page as platform } from '../src/platform.ts';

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
      checks: [
        ...checks,
        {
          id: 'box-size',
          found: {
            status: 'ok',
            ran_at: recent,
            cadence_minutes: 1440,
            rows: [{ day: '2026-12-24', disk_used_percent: usedPct }],
          },
        },
      ],
      faults: {
        rows: { generated_utc: recent, rows: [] },
        check: { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] },
      },
    },
    '',
    now,
  );

test('a known failure is never hidden by a signal that cannot be told', () => {
  const unit = { unit: 'a.service', kind: 'service', active_state: 'active' };
  // The units scan is partial, yet another box check failed: the page is bad, and says why.
  const full = box(
    [unit],
    [
      { id: 'box-units', found: { status: 'unknown', ran_at: recent } },
      {
        id: 'alert-delivery',
        found: { status: 'error', ran_at: recent, cadence_minutes: 15, label: 'Alert delivery' },
      },
    ],
    95,
  );
  assert.equal(tone(full), BAD);
  assert.match(full, /alerts may not reach anyone/);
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

test('a night runs 7 PM to 7 PM Pacific, is named by its start, and an impossible date is no night', () => {
  assert.equal(Number.isNaN(closes('2026-02-30')), true);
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
  const failed = block(
    { rows: at, check: { status: 'error', ran_at: recent, cadence_minutes: 60, findings: [] } },
    now,
  );
  assert.equal(failed.tone, 'unknown');
  assert.doesNotMatch(failed.html, /No fault is open/);
  // The table is old: a run that could not read faults wrote nothing, so the file only aged.
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  assert.equal(
    block(
      {
        rows: { generated_utc: old, rows: [] },
        check: { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] },
      },
      now,
    ).tone,
    'unknown',
  );
  // A fault with no treatment is bad, and named.
  const loose = block(
    {
      rows: {
        generated_utc: recent,
        rows: [{ component: 'x', condition: 'y failed', treatment: 'unrouted', age_hours: 200 }],
      },
      check: { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] },
    },
    now,
  );
  assert.equal(loose.tone, 'bad');
  assert.match(loose.html, /No treatment yet/);
  assert.match(loose.html, /8 days/);
  const check = { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] };
  // A treatment that is missing or unknown is no treatment, so it needs someone too.
  const untold = block({ rows: { generated_utc: recent, rows: [{ component: 'x', age_hours: 2 }] }, check }, now);
  assert.equal(untold.tone, 'bad');
  // A row with no age, or not a row at all, makes the table not known rather than "0 h".
  for (const row of [{ component: 'x', treatment: 'fix' }, 'x'])
    assert.equal(block({ rows: { generated_utc: recent, rows: [row] }, check }, now).tone, 'unknown');
  // A verdict from another run than the table's does not vouch for it.
  const earlier = new Date(now.getTime() - 3_600_000).toISOString();
  assert.equal(block({ rows: { generated_utc: earlier, rows: [] }, check }, now).tone, 'unknown');
  // The load's own status words are shown as text, never as markup.
  const marked = block({ rows: at, check: { ...check, status: '<b>x</b>' } }, now);
  assert.doesNotMatch(marked.html, /<b>/);
});

test('a page that only shows figures is never green', () => {
  assert.notEqual(tone(top('Two figures.', 'plain', [{ label: 'A', value: '3', tone: 'plain' }])), GOOD);
});

test("Gen's failed test names the check that failed before the wording notes", async () => {
  const { AGENTS, page } = await import('../src/gen.ts');
  const html = page(
    AGENTS[0],
    {
      checks: [],
      usage: [],
      tests: {
        ran_at: recent,
        cadence_minutes: 60,
        cases: [{ case: 'github', passed: false, failed: ['consistent'], reasons: ['prose:long_quote'] }],
      },
    },
    '',
    now,
  );
  assert.match(html, /failed: consistent; notes: prose:long_quote/);
});

test('a plan track without its counts leaves the open plan items not known, never a smaller total', async () => {
  const { page: delivery } = await import('../src/delivery.ts');
  const track = (name: string, counts: object) => ({ table: 'track', track: name, state: 'open', ...counts });
  const shown = (rows: object[]) => delivery({ plan: { generated_utc: recent, rows }, lines: [] }, now);
  const whole = shown([
    track('s#1', { open: 5, opened_7d: 3, closed_7d: 1 }),
    track('s#2', { open: 2, opened_7d: 0, closed_7d: 2 }),
    { table: 'track', track: 's#3', state: 'closed', open: 9, opened_7d: 9, closed_7d: 0 },
  ]);
  assert.match(whole, /7 plan items open in 2 tracks \(down 0 in 7 days: 3 opened, 3 closed\)/);
  const partial = shown([track('s#1', { open: 5, opened_7d: 3, closed_7d: 1 }), track('s#2', { open: 2 })]);
  assert.match(partial, /Open plan items are not known/);
});

test("a box size record past its valid-until leaves the disk's use unknown, never its last figure", async () => {
  const { page: resources } = await import('../src/resources.ts');
  const size = (valid_until: string) => ({
    id: 'box-size',
    found: { status: 'ok', ran_at: recent, valid_until, rows: [{ day: '2026-12-24', disk_used_percent: 40 }] },
  });
  const later = new Date(now.getTime() + 3_600_000).toISOString();
  const earlier = new Date(now.getTime() - 60_000).toISOString();
  const page = (check: object) =>
    resources(
      {
        box: { units: [], checks: [check as never], faults: { rows: {}, check: {} } },
        meters: [],
        minutes: {},
        shipru: {},
      },
      now,
    );
  assert.match(page(size(later)), /<b>40\.0%<\/b><span>Disk used/);
  assert.match(page(size(earlier)), /<b>–<\/b><span>Disk used/);
});

test('the disk keeps no limit of its own, so it never disagrees with the box disk alarms', async () => {
  const { page: resources } = await import('../src/resources.ts');
  const html = resources(
    {
      box: {
        units: [],
        checks: [
          {
            id: 'box-size',
            found: {
              status: 'ok',
              ran_at: recent,
              cadence_minutes: 1440,
              rows: [{ day: '2026-12-24', disk_used_percent: 85.1 }],
            },
          },
        ],
        faults: { rows: {}, check: {} },
      },
      meters: [],
      minutes: {},
      shipru: {},
    },
    now,
  );
  assert.match(html, /85\.1%/);
  assert.match(html, /Judged by its alarms/);
  assert.doesNotMatch(html, /near a limit: [^.]*disk/i);
});

test('a cost line that spends with no budget leaves the month not known, never on track', () => {
  const line = (line_id: string, verdict: string, mtd_usd: number) => ({ line_id, service: line_id, verdict, mtd_usd });
  const page = (rows: object[]) =>
    costs(
      {
        ledger: {
          generated_utc: recent,
          rows: [
            { line_id: 'total', mtd_usd: 10, budget_usd: 100, forecast_usd: 20, billing_period: '2026-12' },
            ...rows,
          ],
        },
        minutes: {
          generated_utc: recent,
          window: { start: '2026-12-24T00:00:00Z' },
          total_minutes: 1,
          projected_minutes: 2,
          daily_cap: 100,
          complete: true,
          repositories: [],
        },
        health: {
          generated_utc: recent,
          reconciliation: 'pass',
          aws_ledger_usd: 10,
          aws_reference_usd: 10,
          aws_gap_usd: 0,
        },
        minutesCheck: { status: 'ok', ran_at: recent, cadence_minutes: 120, findings: [] },
      },
      now,
    );
  assert.equal(tone(page([line('Unused', 'No budget', 0)])), GOOD);
  const spending = page([line('Newly used', 'No budget', 3)]);
  assert.notEqual(tone(spending), GOOD);
  assert.match(spending, /Not known: newly used \(spends with no budget\)/);
  // With no current record of credits, the gross spend must not read as cash.
  assert.match(spending, /the cash spent, is not known/);
});

test('the minutes counted in the first hour of a day are shown, though the meter projects nothing yet', () => {
  const page = (minutes: object) =>
    costs(
      {
        ledger: {
          generated_utc: recent,
          rows: [{ line_id: 'total', mtd_usd: 10, budget_usd: 100, forecast_usd: 20, billing_period: '2026-12' }],
        },
        minutes: {
          generated_utc: recent,
          window: { start: '2026-12-24T00:00:00Z' },
          total_minutes: 22,
          projected_minutes: null,
          daily_cap: 100,
          complete: true,
          repositories: [],
          ...minutes,
        },
        health: {
          generated_utc: recent,
          reconciliation: 'pass',
          aws_ledger_usd: 10,
          aws_reference_usd: 10,
          aws_gap_usd: 0,
        },
        minutesCheck: { status: 'ok', ran_at: recent, cadence_minutes: 120, findings: [] },
      },
      now,
    );
  assert.match(page({}), /22 paid GitHub Actions minutes today[^.]*too early in the day to project; the cap is 100/);
  assert.equal(tone(page({})), GOOD);
  assert.notEqual(tone(page({ total_minutes: 101 })), GOOD);
  assert.match(page({ complete: false }), /at least 22 paid GitHub Actions minutes/);
  assert.notEqual(tone(page({ complete: false })), GOOD);
  assert.notEqual(tone(page({ projected_minutes: undefined })), GOOD);
});

test('a live cost ledger that carries the credit split gives the gross, credit and cash note without a shadow file', () => {
  const html = costs(
    {
      ledger: {
        generated_utc: recent,
        rows: [
          {
            line_id: 'total',
            mtd_usd: 40,
            budget_usd: 100,
            forecast_usd: 60,
            billing_period: '2026-12',
            gross_mtd_usd: 100,
            credit_usd: 60,
          },
          {
            line_id: 'gpu',
            service: 'GPU',
            verdict: 'On track',
            gross_mtd_usd: 100,
            credit_usd: 60,
            mtd_usd: 40,
          },
        ],
      },
      minutes: {
        generated_utc: recent,
        window: { start: '2026-12-24T00:00:00Z' },
        total_minutes: 1,
        projected_minutes: 2,
        daily_cap: 100,
        complete: true,
        repositories: [],
      },
      minutesCheck: { status: 'ok', ran_at: recent, cadence_minutes: 120, findings: [] },
    },
    now,
  );
  assert.match(
    html,
    /GPU: \$100 is use before credit; \$60 of it was paid by a prepaid credit, so the cash spent is \$40/,
  );
  assert.doesNotMatch(html, /total: \$100/);
  assert.doesNotMatch(html, /until the new cost ledger takes over on 12-31/);
});

test('a live cost ledger without credit_usd and no shadow file says the cash spent is not known', () => {
  const html = costs(
    {
      ledger: {
        generated_utc: recent,
        rows: [
          { line_id: 'total', mtd_usd: 10, budget_usd: 100, forecast_usd: 20, billing_period: '2026-12' },
          { line_id: 'gpu', service: 'GPU', verdict: 'On track', mtd_usd: 10 },
        ],
      },
      minutes: {
        generated_utc: recent,
        window: { start: '2026-12-24T00:00:00Z' },
        total_minutes: 1,
        projected_minutes: 2,
        daily_cap: 100,
        complete: true,
        repositories: [],
      },
      minutesCheck: { status: 'ok', ran_at: recent, cadence_minutes: 120, findings: [] },
    },
    now,
  );
  assert.match(html, /the cash spent, is not known/);
});

test('a units scan that read every unit and found something still shows the units, so a failed unit is never hidden', () => {
  const failed = { unit: 'a.service', kind: 'service', active_state: 'failed' };
  const scan = (status: string) => ({
    id: 'box-units',
    found: { status, ran_at: recent, cadence_minutes: 15, summary: '1 units read' },
  });
  const seen = box([failed], [scan('attention'), ok('alert-delivery')], 40);
  assert.match(seen, /a\.service/);
  assert.doesNotMatch(seen, /cannot be fully seen/);
  const errored = box([failed], [scan('error'), ok('alert-delivery')], 40);
  assert.match(errored, /cannot be fully seen/);
});
