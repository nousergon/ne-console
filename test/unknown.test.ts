import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { page as crucible, read as crucibleRead } from '../src/crucible.ts';
import { CHECK, MESSAGES, ROWS } from '../src/faults.ts';
import { OWN, serve } from '../src/main.ts';
import { page as media } from '../src/media.ts';
import { MENU } from '../src/menu.ts';
import { page as models } from '../src/models.ts';
import { LEDGER, PLAN } from '../src/plan.ts';
import { page as platform, read as platformRead } from '../src/platform.ts';
import { page as router } from '../src/router.ts';
import type { S3 } from '../src/s3.ts';

const GOOD = '#d7f5dd';
/** Every line a page uses to say nothing is wrong: none may stand on a record that could not be read or is old. */
const ALL_CLEAR =
  /Every feed ran|every model answers|No unit failed|nothing waits for you|books agree|no alert open|No alert is open|No line has spent|0 on stale data|no component needs someone|no job is failing|components are ok|No open issue|spend is inside budget|every source was read|every open track is moving/;
const OLD = '2026-11-01T00:00:00Z';

/** A store whose every record is a healthy answer written weeks ago: what a writer that stopped leaves behind. */
const oldOk = JSON.stringify({
  status: 'ok',
  summary: { n_orders: 3, n_filled: 3 },
  ran_at: OLD,
  generated_utc: OLD,
  valid_until: OLD,
  cadence_minutes: 15,
  trading_day: '2026-11-01',
  clean: true,
  clauses_met: 10,
  clauses_total: 10,
  rows: [
    { line_id: 'total', mtd_usd: 10, budget_usd: 100, forecast_usd: 20 },
    { table: 'day', day: '2026-11-01', landed: 50 },
    { model: 'ALL', source: 'ALL', category: 'ALL', state: 'complete', day: '2026-11-01', calls: 9 },
    { unit: 'a.service', kind: 'service', active_state: 'active' },
    { lifecycle: 'in-service', state: 'ok', product: 'Crucible', component_id: 'x' },
  ],
});
/** A store whose every record is current and says ok, but carries none of the fields a page reads. */
const hollow = (): string => {
  const at = Date.now();
  return JSON.stringify({
    status: 'ok',
    ran_at: new Date(at - 60_000).toISOString(),
    generated_utc: new Date(at - 60_000).toISOString(),
    generated_at: new Date(at - 60_000).toISOString(),
    valid_until: new Date(at + 3_600_000).toISOString(),
    cadence_minutes: 60,
  });
};
const stores: Record<string, S3> = {
  'every record is current but carries none of the fields its page reads': {
    list: async (prefix) => [{ key: `${prefix}${new Date().toISOString().slice(0, 10)}.json`, modified: new Date() }],
    get: async () => hollow(),
    folders: async () => [],
  },
  'none of its records can be read': {
    list: async () => [],
    get: async () => Promise.reject(new Error('unread')),
    folders: async () => [],
  },
  'every record is weeks old': {
    list: async (prefix) => [{ key: `${prefix}2026-11-01.json`, modified: new Date(OLD) }],
    get: async () => oldOk,
    folders: async (prefix) => [`${prefix}2026-11-01/`],
  },
};

for (const [when, s3] of Object.entries(stores)) {
  test(`no page reads green or all clear when ${when}`, async () => {
    const server = serve(() => {}, '', { s3, trading: s3, sources: {}, asks: 'a/', components: 'c/' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    try {
      for (const item of MENU.items) {
        const answer = await fetch(`http://127.0.0.1:${port}/own/${item.slug}`);
        const body = await answer.text();
        assert.equal(answer.status, 200, `${item.slug}: no page`);
        const first = /<p class="verdict" style="background:([^"]+)"/.exec(body)?.[1];
        assert.ok(first, `${item.slug}: no verdict`);
        assert.notEqual(first, GOOD, `${item.slug}: verdict is green`);
        // A current check that says ok may colour its own tile; an unread or old record may colour none.
        if (!when.startsWith('every record is current'))
          assert.doesNotMatch(
            body,
            new RegExp(`class="tile" style="background:${GOOD}"`),
            `${item.slug}: a tile is green`,
          );
        assert.doesNotMatch(body, ALL_CLEAR, `${item.slug}: says all clear`);
      }
    } finally {
      server.close();
    }
  });
}

const now = new Date('2026-12-24T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const verdictTone = (html: string) => /<p class="verdict" style="background:([^"]+)"/.exec(html)?.[1];

test('an unreadable or not-yet-written broker check is not covered by the clean check of the day before', async () => {
  const days: Record<string, string> = {
    'crucible/trader/reconciliation/2026-12-23.json': JSON.stringify({ trading_day: '2026-12-23', clean: true }),
    // As the trader files them: under the data day before, with the day it traded inside.
    'crucible/trader/execution_shortfall/2026-12-23.json': JSON.stringify({
      trading_day: '2026-12-23',
      calendar_date: '2026-12-24',
      summary: { n_orders: 2, n_filled: 2 },
    }),
    'crucible/trader/order_books/2026-12-23.json': JSON.stringify({
      trading_day: '2026-12-23',
      session_date: '2026-12-24',
      rows: [],
    }),
  };
  const store: S3 = {
    list: async (prefix) =>
      [...Object.keys(days), 'crucible/trader/reconciliation/2026-12-24.json']
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, modified: now })),
    get: async (key) =>
      days[key] ??
      (key.endsWith('latest.json') ? JSON.stringify({ generated_utc: recent }) : Promise.reject(new Error('unread'))),
  };
  const found = await crucibleRead(store, store);
  const html = crucible(found, '', now);
  assert.notEqual(verdictTone(html), GOOD);
  assert.doesNotMatch(html, /books agree/);
  // The session of the 24th arrives before its broker check: the clean check of the 23rd does not cover it.
  const unchecked = crucible({ ...found, reconciliations: found.reconciliations.slice(0, -1) }, '', now);
  assert.doesNotMatch(unchecked, /books agree/);
  assert.match(unchecked, /have not been checked against the broker yet/);
  // The session record itself can't be read: a current clean check of an earlier day does not stand in for it.
  const unread = crucible(
    { ...found, orders: undefined, reconciliations: [{ trading_day: '2026-12-24', clean: true }] } as never,
    '',
    now,
  );
  assert.doesNotMatch(unread, /books agree/);
  // Today's session record is not out yet, so the newest readable one is yesterday's: today's clean check is not
  // yesterday's.
  const mismatched = crucible(
    { ...found, reconciliations: [{ trading_day: '2026-12-25', clean: true }] } as never,
    '',
    new Date('2026-12-25T18:00:00Z'),
  );
  assert.doesNotMatch(mismatched, /books agree/);
});

test('a session filed under the day before is paired with the broker check of the day it traded', async () => {
  const days: Record<string, string> = {
    'crucible/trader/reconciliation/2026-12-24.json': JSON.stringify({ trading_day: '2026-12-24', clean: true }),
    'crucible/trader/execution_shortfall/2026-12-23.json': JSON.stringify({
      trading_day: '2026-12-23',
      calendar_date: '2026-12-24',
      summary: { n_orders: 2, n_filled: 2 },
    }),
    'crucible/trader/order_books/2026-12-23.json': JSON.stringify({
      trading_day: '2026-12-23',
      session_date: '2026-12-24',
      rows: [],
    }),
  };
  const store: S3 = {
    list: async (prefix) =>
      Object.keys(days)
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, modified: now })),
    get: async (key) =>
      days[key] ??
      (key.endsWith('latest.json') ? JSON.stringify({ generated_utc: recent }) : Promise.reject(new Error('unread'))),
  };
  const found = await crucibleRead(store, store);
  assert.match(crucible(found, '', now), /books agree/);
  // A session record that doesn't say which day it traded pairs with no check.
  const undated = { ...found, orders: { ...found.orders, calendar_date: undefined } } as never;
  assert.doesNotMatch(crucible(undated, '', now), /books agree/);
});

test('a missing disk record is unknown, not healthy', () => {
  const box = platform(
    {
      units: [{ unit: 'a.service', kind: 'service', active_state: 'active' }],
      unitsAt: recent,
      faults: { rows: {}, check: {} },
      checks: [
        { id: 'box-units', found: { status: 'ok', ran_at: recent, cadence_minutes: 15 } },
        { id: 'alert-delivery', found: { status: 'ok', ran_at: recent, cadence_minutes: 180 } },
      ],
    },
    '',
    now,
  );
  assert.notEqual(verdictTone(box), GOOD);
});

test('a missing model check keeps an otherwise healthy router from reading green', () => {
  const rows = Array.from({ length: 14 }, (_, at) => ({
    day: new Date(now.getTime() - (at + 1) * 86_400_000).toISOString().slice(0, 10),
    model: 'ALL',
    source: 'ALL',
    category: 'ALL',
    state: 'complete',
    calls: 4,
    spend_usd: 1,
    latency_ms_p95: 500,
  }));
  const daily = { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] };
  const usage = { rows, written: recent, daily };
  assert.equal(verdictTone(router({ ...usage, models: daily }, '', now)), GOOD);
  const html = router({ ...usage, models: {} }, '', now);
  assert.notEqual(verdictTone(html), GOOD);
  assert.match(html, /<b>not known<\/b><span>Models answer<\/span>/);
  assert.match(html, /whether the models answer is not known/);
  assert.match(html, /Not known: the model check is missing or out of date\./);
});

test("a units scan that missed a unit never says no unit failed, even beside the last full scan's ok", () => {
  // The collector restarted 30 seconds after a full scan and published partial rows before its own verdict.
  const earlier = new Date(Date.parse(recent) - 30_000).toISOString();
  const mismatched = platform(
    {
      units: [{ unit: 'a.service', kind: 'service', active_state: 'active', avg_cpu_share_pct: null }],
      unitsAt: recent,
      faults: { rows: {}, check: {} },
      checks: [
        {
          id: 'box-units',
          found: {
            status: 'ok',
            ran_at: earlier,
            summary: '1 of 1 ok. systemd-read: 1 units read',
            cadence_minutes: 15,
          },
        },
        { id: 'alert-delivery', found: { status: 'ok', ran_at: recent, cadence_minutes: 180 } },
        {
          id: 'box-size',
          found: {
            status: 'ok',
            ran_at: recent,
            cadence_minutes: 1440,
            rows: [{ day: '2026-12-24', disk_used_percent: 12 }],
          },
        },
      ],
    },
    '',
    now,
  );
  assert.notEqual(verdictTone(mismatched), GOOD);
  assert.doesNotMatch(mismatched, /no unit failed|0\.0%/);
  const html = platform(
    {
      units: [{ unit: 'a.service', kind: 'service', active_state: 'active', avg_cpu_share_pct: null }],
      unitsAt: recent,
      faults: { rows: {}, check: {} },
      checks: [
        { id: 'box-units', found: { status: 'unknown', ran_at: recent, cadence_minutes: 15 } },
        { id: 'alert-delivery', found: { status: 'ok', ran_at: recent, cadence_minutes: 180 } },
      ],
    },
    '',
    now,
  );
  assert.notEqual(verdictTone(html), GOOD);
  assert.doesNotMatch(html, /no unit failed|No unit failed/);
});

test('media shows a whole note instead of its first sentence', () => {
  const html = media(
    {
      drills: { drills: [], unread: [] },
      index: {
        week: '2026-12-20',
        generated_at: recent,
        sources: [{ name: 'a', ok: true }],
        summary: { still_unread: 0 },
        current: [
          {
            title: 'Three',
            url: 'https://example.com/three',
            note: 'First sentence here. Second sentence follows. Third one too.',
          },
          {
            title: 'Abbreviation',
            url: 'https://example.com/abbreviation',
            note: 'Teams cut cost, e.g. 2.5% of spend. Next sentence. Last one.',
          },
          {
            title: 'No stop',
            url: 'https://example.com/none',
            why: 'A note with no full stop at all',
          },
        ],
      },
    },
    now,
  );
  assert.match(html, /<p>First sentence here\.<\/p>/);
  assert.doesNotMatch(html, /Second sentence follows/);
  assert.match(html, /<p>Teams cut cost, e\.g\. 2\.5% of spend\.<\/p>/);
  assert.doesNotMatch(html, /Next sentence/);
  assert.match(html, /<p>A note with no full stop at all<\/p>/);
});

test('router counts a partial day as complete', () => {
  const days = Array.from({ length: 14 }, (_, at) =>
    new Date(Date.parse('2026-12-10T00:00:00Z') + at * 86_400_000).toISOString().slice(0, 10),
  );
  const rows = days.map((day, at) => ({
    model: 'ALL',
    source: 'ALL',
    category: 'ALL',
    state: at < 12 ? 'complete' : 'partial',
    day,
    calls: 4,
  }));
  const html = router(
    {
      rows,
      written: recent,
      daily: { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] },
      models: {},
    },
    '',
    now,
  );
  const tile =
    /<div class="tile" style="background:([^"]+)"[^>]*><b>([^<]+)<\/b><span>Complete days, last 14<\/span>/.exec(html);
  assert.equal(tile?.[2], '12 of 14');
  assert.equal(tile?.[1], '#fde9c8');
});

test('calls recorded without a model name never read as a model called unknown', () => {
  const html = models(
    {
      rows: [
        { model: 'ALL', source: 'ALL', category: 'ALL', state: 'complete', day: '2026-12-23', calls: 4 },
        { model: 'unknown', source: 'trace', category: 'praxis', state: 'complete', day: '2026-12-23', calls: 4 },
      ],
      written: recent,
      daily: { status: 'ok', ran_at: recent, cadence_minutes: 60, findings: [] },
      models: {},
    },
    {},
    { problem: '' },
    now,
  );
  assert.match(html, /<td>no model name recorded<\/td>/);
  assert.doesNotMatch(html, /<td>unknown<\/td>/);
});

test('router never names a usage day by its start anywhere on the page', () => {
  const html = router(
    {
      rows: [
        {
          model: 'ALL',
          source: 'ALL',
          category: 'ALL',
          state: 'complete',
          day: '2026-12-25',
          day_end: '2026-12-27T03:00:00+00:00',
          calls: 4,
        },
        {
          model: 'm',
          source: 'trace',
          category: 'praxis',
          state: 'complete',
          day: '2026-12-25',
          day_end: '2026-12-27T03:00:00+00:00',
          calls: 4,
        },
      ],
      written: '2026-12-27T20:50:00Z',
      daily: { status: 'ok', ran_at: '2026-12-27T20:50:00Z', cadence_minutes: 60, findings: [] },
      models: {},
    },
    '',
    new Date('2026-12-27T21:00:00Z'),
  );
  assert.equal(html.match(/the day ending Dec 26, 7 PM PST/g)?.length, 2);
  assert.doesNotMatch(html, /2026-12-25|Dec 25/);
});

const snapshot = '2026-12-28T12:00:00Z';
const snapshotPT = 'Mon, Dec 28, 4:00 AM PT';
const issue = (number: number) => `https://github.com/example/project/issues/${number}`;
async function repairs(faults: object[], items: object[], changes: Record<string, unknown> = {}) {
  const records: Record<string, unknown> = {
    [ROWS]: { generated_utc: snapshot, rows: faults.map((row) => ({ age_hours: 3, ...row })) },
    [CHECK]: { ran_at: snapshot, status: 'ok', findings: [] },
    [LEDGER]: { ran_at: snapshot, status: 'ok' },
    [PLAN]: { generated_utc: snapshot, rows: items.map((row) => ({ table: 'item', ...row })) },
    ...changes,
  };
  const found = await platformRead({
    list: async () => [],
    get: async (key) => {
      if (!records[key]) throw new Error('missing');
      return JSON.stringify(records[key]);
    },
  });
  return platform(found, '', new Date('2026-12-28T12:30:00Z'));
}

test('an issue link alone does not mean a repair started, even beyond the five oldest faults', async () => {
  const page = await repairs(
    [
      {},
      { treatment: 'incident', work_link: 'https://github.com/example/project/pull/4' },
      ...[1, 2, 3, 4, 5].map((n) => ({ treatment: 'fix', work_link: issue(n) })),
      { treatment: 'waiting', wait_until: '2026-12-28T12:15:00Z' },
    ],
    [
      { url: issue(1), state: 'not started' },
      { url: issue(2), state: 'not started', blocked_by: [{ open: true }] },
      { url: issue(3), state: 'done' },
      { url: `${issue(4).replace('project', 'Project')}/#details`, state: 'in progress' },
      { url: issue(5), state: 'waiting', waits_for: 'proof: next run' },
    ],
  );
  assert.ok(page.includes(`Open faults: 5 without a started repair, 2 under repair (as of ${snapshotPT})`));
});

test('a ledger finding and an issue outside the plan do not hide known repairs', async () => {
  const page = await repairs(
    [{}, { work_link: issue(1) }, { work_link: issue(2) }],
    [{ url: issue(1), state: 'in progress' }],
    { [LEDGER]: { ran_at: snapshot, status: 'attention' } },
  );
  assert.ok(
    page.includes(
      `Open faults: 1 without a started repair, 1 under repair, 1 with a repair issue that the plan doesn't hold (as of ${snapshotPT})`,
    ),
  );
});

test('expired or invalid waits and repeated faults on a dropped issue still count', async () => {
  const page = await repairs(
    [
      { treatment: 'waiting', wait_until: OLD },
      { treatment: 'waiting', wait_until: '2027-02-30T00:00:00Z' },
      { work_link: issue(1) },
      { work_link: issue(1) },
    ],
    [{ url: issue(1), state: 'dropped' }],
  );
  assert.match(page, /Open faults: 4 without a started repair/);
});

test('waiting for approval does not count as waiting for proof', async () => {
  const page = await repairs([{ work_link: issue(1) }], [{ url: issue(1), state: 'waiting', waits_for: 'approval' }]);
  assert.match(page, /Open faults: 1 without a started repair/);
});

test('an open blocker cannot undo a repair already waiting for proof', async () => {
  const page = await repairs(
    [{ work_link: issue(1) }],
    [{ url: issue(1), state: 'waiting', waits_for: 'proof', blocked_by: [{ open: true }] }],
  );
  assert.match(page, /Open faults: 0 without a started repair, 1 under repair/);
});

test('missing evidence never reads as zero or hides a validated fault table', async () => {
  assert.match(await repairs([], []), /Open faults: 0 without a started repair \(as of/);
  const unknown = /Open faults: unknown/;
  assert.match(
    await repairs([], [], {
      [ROWS]: { generated_utc: OLD, rows: [] },
      [CHECK]: { ran_at: OLD, status: 'ok', findings: [] },
    }),
    unknown,
  );
  for (const changes of [
    { [LEDGER]: undefined },
    { [LEDGER]: { ran_at: snapshot } },
    { [LEDGER]: { ran_at: snapshot.slice(0, -1), status: 'attention' } },
    {
      [LEDGER]: { ran_at: '2026-12-28T13:00:00Z', status: 'attention' },
      [PLAN]: { generated_utc: '2026-12-28T13:00:00Z', rows: [] },
    },
    { [LEDGER]: { ran_at: snapshot, status: 'error' } },
    { [LEDGER]: { ran_at: snapshot, status: 'attention', valid_until: OLD } },
    { [LEDGER]: { ran_at: OLD, status: 'ok' } },
    { [LEDGER]: { ran_at: '2026-12-28T11:00:00Z', status: 'ok' } },
    { [PLAN]: { generated_utc: OLD, rows: [] } },
    { [PLAN]: { generated_utc: snapshot } },
  ]) {
    const page = await repairs([{ component: 'still visible' }], [], changes);
    assert.match(page, unknown);
    assert.match(page, /still visible/);
  }
});

test('missing, unusable or conflicting items count outside the plan', async () => {
  for (const items of [
    [{ url: issue(1).replace('example', 'other'), state: 'in progress' }],
    [{ url: issue(1).replace('project', 'other'), state: 'in progress' }],
    [{ url: issue(1), state: 'open', blocked_by: [{ open: true }] }],
    [{ url: issue(1), table: 'track', state: 'in progress' }],
    [
      { url: issue(1), state: 'in progress' },
      { url: issue(1), state: 'done' },
      { url: issue(1), state: 'in progress' },
    ],
    [
      { url: issue(1), state: 'in progress' },
      { url: issue(1), state: 'waiting', waits_for: 'proof' },
    ],
  ]) {
    assert.match(
      await repairs([{ work_link: issue(1) }], items),
      /Open faults: 0 without a started repair, 1 with a repair issue that the plan doesn't hold/,
    );
  }
});

const messages = { day: '2026-12-27', telegram_delivered: 10, asked_nothing: 5, asked_action: 3, not_known: 2 };

test('missing counts look like a quiet day', async () => {
  for (const record of [
    undefined,
    { generated_utc: '2026-12-28T09:29:59Z', rows: [messages] },
    { generated_utc: snapshot, rows: [{ ...messages, day: '2026-12-26' }] },
    { generated_utc: snapshot, rows: [messages, messages] },
    { generated_utc: snapshot, rows: [{ ...messages, asked_nothing: 11 }] },
    { generated_utc: snapshot, rows: [{ ...messages, not_known: null }] },
    ...[undefined, -1, 1.5, '2', 11].map((asked_action) => ({
      generated_utc: snapshot,
      rows: [messages, { ...messages, day: '2026-12-26', asked_action }],
    })),
  ]) {
    const page = await repairs([], [], { [MESSAGES]: record });
    assert.match(page, /Telegram messages yesterday that asked nothing of you: unknown\./);
    assert.match(page, /No fault is open/);
  }
});

test('a day with unknown delivery disappears from Platform', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    ...messages,
    day: `2026-12-${21 + i}`,
    ...(i === 0
      ? { telegram_delivered: 0, asked_nothing: 0, asked_action: 0 }
      : { telegram_delivered: 16 - i, asked_action: 9 - i }),
  }));
  const page = await repairs([], [], { [MESSAGES]: { generated_utc: snapshot, rows } });
  assert.match(
    page,
    /Open faults: 0 without a started repair.*?<\/p><p>Telegram messages yesterday that asked nothing of you: 5 of 10 \(2 not known\)\./,
  );
  assert.deepEqual(
    [...page.matchAll(/<tr><td>2026-12-\d\d<\/td>.*?<\/tr>/g)].map((match) => match[0]),
    rows
      .reverse()
      .map(
        ({ day, telegram_delivered, asked_nothing, asked_action }) =>
          `<tr><td>${day}</td><td>${telegram_delivered}</td><td>${asked_nothing}</td><td>${asked_action}</td><td>2</td></tr>`,
      ),
  );
});

function messagePage(at: string, rows: (typeof messages)[]) {
  const faults = { rows: {}, check: {}, messages: { generated_utc: at, rows } };
  return platform({ units: [], checks: [], faults }, '', new Date(at));
}

test('UTC midnight selects the wrong Pacific yesterday', () => {
  const page = messagePage('2026-12-28T06:30:00Z', [messages, { ...messages, day: '2026-12-26', asked_nothing: 7 }]);
  assert.match(page, /asked nothing of you: 7 of 10/);
  assert.equal(
    page.match(/<tr><td>2026-12-.*?<\/tr>/)?.[0],
    '<tr><td>2026-12-26</td><td>10</td><td>7</td><td>3</td><td>2</td></tr>',
  );
});

test('a short Pacific day skips a date in the completed week', () => {
  const page = messagePage('2026-03-09T07:30:00Z', [{ ...messages, day: '2026-03-08' }]);
  assert.deepEqual(
    [...page.matchAll(/<tr><td>2026-03-(\d\d)<\/td>/g)].map((match) => match[1]),
    ['08', '07', '06', '05', '04', '03', '02'],
  );
  assert.ok(page.includes('<td>2026-03-07</td><td>–</td><td>–</td><td>–</td><td>–</td>'));
});

test('a second Platform request does not reuse message counts after a failed read', async () => {
  let record = JSON.stringify({ generated_utc: snapshot, rows: [messages] });
  const records = {
    sources: {},
    s3: {
      list: async () => [],
      get: async (key: string) => {
        if (key === MESSAGES) return record;
        throw new Error('missing');
      },
    },
  };
  const render = OWN.platform;
  assert.ok(render);
  const page = () => render(records, new Date(snapshot), () => {}, new URLSearchParams());
  assert.match(await page(), /asked nothing of you: 5 of 10/);
  record = '{';
  assert.match(await page(), /asked nothing of you: unknown/);
});
