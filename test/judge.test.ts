import assert from 'node:assert/strict';
import { test } from 'node:test';
import { top } from '../src/blocks.ts';
import { page as costs } from '../src/costs.ts';
import { page as crucible } from '../src/crucible.ts';
import { block } from '../src/faults.ts';
import { page as platform } from '../src/platform.ts';
import { closes, page as praxis } from '../src/praxis.ts';

const now = new Date('2026-12-24T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const tone = (html: string) => /<p class="verdict" style="background:([^"]+)"/.exec(html)?.[1];
const GOOD = '#d7f5dd';
const BAD = '#fdd8d8';
const UNKNOWN = '#fde9c8';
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
      { id: 'box_memory_headroom', found: { status: 'error', ran_at: recent, cadence_minutes: 15, label: 'Memory' } },
    ],
    95,
  );
  assert.equal(tone(full), BAD);
  assert.match(full, /not ok: Memory/);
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
  const read = (rows: unknown[]) =>
    praxis(
      {
        praxis: { generated_utc: recent, cadence_minutes: 30, rows } as never,
        shipru: { generated_utc: recent, cadence_minutes: 5, rows: [] },
      },
      '',
      now,
    );
  // At 10 AM PT on 12-24, the day named 12-23 is still running and 12-22 is the last finished one.
  const running = read([
    { table: 'day', day: '2026-12-22', landed: 40 },
    { table: 'day', day: '2026-12-23', landed: 1 },
  ]);
  assert.notEqual(tone(running), BAD);
  assert.match(running, /Last finished day \(2026-12-22\): 40 items landed.*1 so far today/);
  // An old last finished day is not known, even below the floor: it says nothing about now.
  const old = read([{ table: 'day', day: '2026-12-19', landed: 1 }]);
  assert.equal(tone(old), UNKNOWN);
  assert.match(old, /figures are old/);
  // A day that is not a date, impossible ones included, is not read as a finished day.
  assert.equal(Number.isNaN(closes('2026-02-30')), true);
  assert.equal(
    tone(
      read([
        { table: 'day', day: '2026-12-22', landed: 40 },
        { table: 'day', day: 'soon', landed: 5 },
      ]),
    ),
    UNKNOWN,
  );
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

test("no page gets a current Praxis record's old days, with or without an open stall", async () => {
  const { page: delivery } = await import('../src/delivery.ts');
  const { builderState } = await import('../src/praxis.ts');
  const stall = { table: 'alert', alert: 'praxis-stalled', message: 'Praxis: praxis-stalled: stall_minutes is 240' };
  for (const extra of [[], [stall]]) {
    const praxis = {
      generated_utc: recent,
      cadence_minutes: 30,
      rows: [{ table: 'day', day: '2026-12-10', landed: 40, last20_first_attempt_pct: 90 }, ...extra],
    };
    const state = builderState({ praxis, shipru: {} }, now);
    assert.deepEqual(state.days, []);
    assert.equal(state.landed, undefined);
    assert.match(state.why ?? '', /figures are old/);
    const html = delivery(
      {
        plan: {
          generated_utc: recent,
          rows: [{ table: 'track', track: 's#1', state: 'open', open: 5, opened_7d: 0, closed_7d: 1 }],
        },
        praxis,
        lines: [],
      },
      now,
    );
    assert.notEqual(tone(html), GOOD);
    assert.doesNotMatch(html, /40 items landed in 7 days/);
  }
});

test('the Shipru and Praxis comparison never counts a withdrawn issue or an unfinished run as ended', async () => {
  const { page: compare } = await import('../src/compare.ts');
  const html = compare(
    {
      praxis: {
        generated_utc: recent,
        cadence_minutes: 30,
        rows: [
          { table: 'run', item: 'krepis#1', outcome: 'landed', started_at: recent },
          { table: 'run', item: 'krepis#2', outcome: 'pending_merge', started_at: recent },
        ],
      },
      shipru: {
        generated_utc: recent,
        cadence_minutes: 5,
        rows: [
          { table: 'issue', item: 'nousergon/agens#1', stage: 'landed', unaided: true, ended: recent, taken: recent },
          { table: 'issue', item: 'nousergon/agens#2', stage: 'withdrawn', ended: recent, taken: recent },
          { table: 'issue', item: 'nousergon/agens#3', stage: 'reviewing', taken: recent, writing_minutes: 9 },
        ],
      },
    } as never,
    { signoff: 'https://example.com/signoff' },
    now,
  );
  assert.match(html, /Shipru: 1 issues ended, 100% without help \(1 of 1\)/);
  assert.match(html, /Praxis: 1 runs ended, 100% landed \(1 of 1\)/);
  assert.match(html, /href="https:\/\/github.com\/nousergon\/krepis\/issues\/1"/);
  // Minutes or failures that only some ended issues record are not summed into a smaller number.
  assert.doesNotMatch(html, /writing 9/);
  assert.match(html, /Failures, and whose<\/td><td[^>]*>not recorded yet/);
});

test('a page that only shows figures is never green', () => {
  assert.notEqual(tone(top('Two figures.', 'plain', [{ label: 'A', value: '3', tone: 'plain' }])), GOOD);
});

test("the comparison never shows Praxis's steps from an old or unreadable issue history, or a partial sum", async () => {
  const { praxisSteps } = await import('../src/compare.ts');
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const rows = [
    {
      repo: 'krepis',
      issue: 1,
      history: [
        { stage: 'ready', at: at(100) },
        { stage: 'claimed', at: at(90) },
        { stage: 'needs_fix', at: at(80), reason_code: 'setup_failed' },
        { stage: 'claimed', at: at(70) },
        { stage: 'needs_fix', at: at(60), reason_code: 'something_new' },
      ],
    },
    // Still in a step: its writing time has no end yet, so none of it is summed.
    { repo: 'krepis', issue: 2, history: [{ stage: 'claimed', at: at(500) }] },
    // Begun before the week: its earlier steps are outside the window, so none of it is summed.
    {
      repo: 'krepis',
      issue: 3,
      history: [
        { stage: 'claimed', at: at(8 * 1440) },
        { stage: 'landed', at: at(30) },
      ],
    },
  ];
  // Praxis writes its history once a sweep day, so one written 20 hours ago is current.
  const good = praxisSteps({ rows, bad: 0, written: new Date(now.getTime() - 20 * 3_600_000) }, now);
  assert.match(good.failures ?? '', /2 failures; naming ours 1, the model 0, the issue 0, not sorted 1/);
  assert.match(good.steps ?? '', /median per issue: waiting 10, writing 20, reviewing 0, merging 0 min, over 1 issues/);
  assert.match(good.steps ?? '', /2 still in a step or begun earlier are left out/);
  const old = new Date(now.getTime() - 30 * 3_600_000);
  for (const found of [
    { rows, bad: 0, written: old },
    { rows, bad: 1, written: now },
    { rows: [], bad: 0, problem: 'x' },
  ])
    assert.equal(praxisSteps(found, now).steps, undefined);
});

test("Gen's failed test names the check that failed before the wording notes", async () => {
  const { page } = await import('../src/gen.ts');
  const html = page(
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
  const shown = (rows: object[]) => delivery({ plan: { generated_utc: recent, rows }, praxis: {}, lines: [] }, now);
  const whole = shown([
    track('s#1', { open: 5, opened_7d: 3, closed_7d: 1 }),
    track('s#2', { open: 2, opened_7d: 0, closed_7d: 2 }),
    { table: 'track', track: 's#3', state: 'closed', open: 9, opened_7d: 9, closed_7d: 0 },
  ]);
  assert.match(whole, /7 plan items open in 2 tracks \(down 0 in 7 days: 3 opened, 3 closed\)/);
  const partial = shown([track('s#1', { open: 5, opened_7d: 3, closed_7d: 1 }), track('s#2', { open: 2 })]);
  assert.match(partial, /Open plan items are not known/);
});

test("a box size record past its valid-until leaves the disk's use unknown, never its last figure", () => {
  const size = (valid_until: string) => ({
    id: 'box-size',
    found: { status: 'ok', ran_at: recent, valid_until, rows: [{ day: '2026-12-24', disk_used_percent: 40 }] },
  });
  const later = new Date(now.getTime() + 3_600_000).toISOString();
  const earlier = new Date(now.getTime() - 60_000).toISOString();
  const page = (check: object) =>
    platform(
      {
        units: [{ unit: 'a.service', kind: 'service', active_state: 'active' }] as never,
        unitsAt: recent,
        checks: [ok('box-units'), ok('alert-delivery'), check as never],
        faults: {
          rows: { generated_utc: recent, rows: [] },
          check: { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] },
        },
      },
      '',
      now,
    );
  assert.match(page(size(later)), /disk 40\.0% full on 2026-12-24/);
  const old = page(size(earlier));
  assert.match(old, /disk use is not known/);
  assert.notEqual(tone(old), GOOD);
});

test('the disk tile keeps no limit of its own, so it never disagrees with the box disk alarms', () => {
  const html = box(
    [{ unit: 'a.service', kind: 'service', active_state: 'active' }],
    [ok('box-units'), ok('alert-delivery')],
    85.1,
  );
  assert.match(html, /disk 85\.1% full on 2026-12-24/);
  assert.doesNotMatch(html, /limit 85%/);
  assert.notEqual(tone(html), BAD);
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
        minutesCheck: { status: 'ok', ran_at: recent, cadence_minutes: 120, findings: [] },
      },
      now,
    );
  assert.equal(tone(page([line('Unused', 'No budget', 0)])), GOOD);
  const spending = page([line('Newly used', 'No budget', 3)]);
  assert.notEqual(tone(spending), GOOD);
  assert.match(spending, /Not known: newly used \(spends with no budget\)/);
});

test('step minutes compare the tools per issue, never as totals over different numbers of issues', async () => {
  const { praxisSteps } = await import('../src/compare.ts');
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  // Three issues each spend 10 minutes writing: the step reads 10, not the 30 a total would show.
  const rows = [1, 2, 3].map((issue) => ({
    repo: 'krepis',
    issue,
    history: [
      { stage: 'claimed', at: at(100) },
      { stage: 'landed', at: at(90) },
    ],
  }));
  const steps = praxisSteps({ rows, bad: 0, written: new Date(now.getTime() - 3_600_000) }, now).steps ?? '';
  assert.match(steps, /writing 10,/);
  assert.match(steps, /over 3 issues/);
});

test('the side-by-side week never counts work either tool began or ended before the week started', async () => {
  const { page: compare } = await import('../src/compare.ts');
  const before = new Date(now.getTime() - 3 * 3_600_000).toISOString();
  const start = new Date(now.getTime() - 3_600_000).toISOString();
  const html = compare(
    {
      praxis: {
        generated_utc: recent,
        cadence_minutes: 30,
        rows: [
          { table: 'run', item: 'krepis#1', outcome: 'landed', started_at: before },
          { table: 'run', item: 'krepis#2', outcome: 'landed', started_at: recent },
        ],
      },
      shipru: {
        generated_utc: recent,
        cadence_minutes: 5,
        rows: [
          { table: 'issue', item: 'o/r#1', stage: 'landed', unaided: true, taken: before, ended: before },
          { table: 'issue', item: 'o/r#2', stage: 'landed', unaided: true, taken: before, ended: recent },
        ],
      },
    } as never,
    { start },
    now,
  );
  assert.match(html, /Shipru since [\d-]+ [\d:]+ UTC: 1 issues ended/);
  assert.match(html, /Praxis: 1 runs ended/);
  assert.doesNotMatch(html, /krepis\/issues\/1"/);
});
