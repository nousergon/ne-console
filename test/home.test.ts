import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/home.ts';

const now = new Date('2026-12-24T18:00:00Z');

test('home never says nothing waits or nothing is broken when its records could not be read', () => {
  const unread = { rows: [], unread: 'The record could not be read.' };
  const html = page(
    {
      waiting: unread,
      lines: [],
      components: unread,
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: { praxis: {}, shipru: {}, problem: 'unread' },
      usage: [],
      overnight: { merged: {}, faults: {}, actions: {} },
    },
    now,
  );
  assert.doesNotMatch(html, /nothing waits for you|no job is failing|inside budget/);
  assert.match(html, /the asks could not be read/);
  assert.match(html, /the table of jobs could not be read/);
  assert.match(html, /spend is not known/);
});

test('home does not say no component needs someone while one cannot be told', () => {
  const until = new Date(now.getTime() + 3_600_000);
  const html = page(
    {
      waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      lines: [],
      components: {
        rows: [{ lifecycle: 'in-service', state: 'unknown', product: 'Gen', component_id: 'gen' }],
        status: 'ok',
        ranAt: now,
        validUntil: until,
      },
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: { praxis: {}, shipru: {}, problem: 'unread' },
      usage: [],
      overnight: { merged: {}, faults: {}, actions: {} },
    },
    now,
  );
  assert.doesNotMatch(html, /no job is failing/);
  assert.match(html, /1 have no reading yet/);
});

test('a stalled Praxis leads the first line of Home and of the Praxis page', async () => {
  const { page: praxisPage } = await import('../src/praxis.ts');
  const until = new Date(now.getTime() + 3_600_000);
  const at = new Date(now.getTime() - 60_000).toISOString();
  const builder = {
    praxis: {
      generated_utc: at,
      cadence_minutes: 30,
      rows: [
        { table: 'day', day: '2026-12-24', landed: 54 },
        {
          table: 'alert',
          alert: 'sweep-producer-failure:praxis-stalled',
          message: 'stall_minutes is 355 (at least 180.0).',
        },
      ],
    },
    shipru: {},
  };
  const html = page(
    {
      waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      lines: [],
      components: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: builder,
      usage: [],
      overnight: { merged: {}, faults: {}, actions: {} },
    },
    now,
  );
  const first = (body: string) => /<p class="verdict"[^>]*>([^<]*)/.exec(body)?.[1] ?? '';
  assert.match(first(html), /^Praxis is stalled/);
  assert.match(first(praxisPage(builder, '', now)), /^Praxis is stalled/);
});

test('a model limit is never shown from an old or stale meter, and never reads green', async () => {
  const { tile } = await import('../src/usage.ts');
  const meter = (observed: Date, stale: boolean) => ({
    meter: { observed_at: observed.toISOString(), stale },
    weekly: { used_percent: 65, resets_at: '2026-12-28T04:00:00Z' },
  });
  const good = tile([{ name: 'Claude', found: meter(now, false) }], now);
  assert.equal(good.value, 'Claude 65%');
  assert.equal(good.tone, 'plain');
  for (const found of [meter(new Date(now.getTime() - 3 * 3_600_000), false), meter(now, true), {}]) {
    const one = tile([{ name: 'Claude', found }], now);
    assert.equal(one.value, 'Claude –');
    assert.equal(one.tone, 'unknown');
  }
});

test('a weekday with no order book for today is never shown as in', async () => {
  const { todayBook } = await import('../src/crucible.ts');
  const found = (session: string) =>
    ({ book: { session_date: session }, reconciliations: [], champions: [], problems: [] }) as never;
  const wednesday = new Date('2026-12-23T16:00:00Z');
  assert.equal(todayBook(found('2026-12-23'), wednesday).tone, 'good');
  assert.equal(todayBook(found('2026-12-22'), wednesday).tone, 'unknown');
  assert.equal(todayBook(found('2026-12-22'), new Date('2026-12-23T13:00:00Z')).value, 'not yet');
  assert.equal(todayBook(found('2026-12-24'), new Date('2026-12-26T16:00:00Z')).tone, 'plain');
});

test("Home's night tile counts Shipru's landings, idle stretch and open reviews from a current record only, and drops Praxis once its record stops", () => {
  const until = new Date(now.getTime() + 3_600_000);
  const at = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const run = (stage: string, taken: number, ended?: number) => ({
    table: 'issue',
    stage,
    taken: at(taken),
    ...(ended === undefined ? {} : { ended: at(ended) }),
  });
  const home = (shipru: Record<string, unknown>, praxisAt = 0) =>
    page(
      {
        waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
        lines: [],
        components: { rows: [], status: 'ok', ranAt: now, validUntil: until },
        trading: { reconciliations: [], champions: [], problems: [] } as never,
        costs: { ledger: {}, minutes: {}, problem: 'unread' },
        praxis: {
          praxis: {
            generated_utc: at(praxisAt),
            cadence_minutes: 30,
            rows: [
              { table: 'day', day: '2026-12-22', landed: 50 },
              { table: 'day', day: '2026-12-23', landed: 2 },
            ],
          },
          shipru,
        },
        usage: [],
        overnight: { merged: {}, faults: {}, actions: {} },
      },
      now,
    );
  // The night began 15 h before `now`. Busy 1-2 h and 12-13 h into it, a review open for the last hour; a landing in
  // the future and one before the night are not counted.
  const rows = [
    run('landed', 14, 13),
    run('landed', 3, 2),
    run('reviewing', 1),
    run('landed', -3, -2),
    run('landed', 31, 30),
  ];
  const tile = (html: string) => /<b>([^<]+)<\/b><span>Landed since [^<]+<\/span><small>([^<]+)<\/small>/.exec(html);
  const fresh = tile(home({ generated_utc: at(0), cadence_minutes: 30, rows }));
  assert.equal(fresh?.[1], '4');
  assert.match(
    fresh?.[2] ?? '',
    /^Shipru 2; Praxis 2; Shipru idle 10 h at most, from .*; 1 in review, the oldest 1 h$/,
  );
  const praxisStopped = tile(home({ generated_utc: at(0), cadence_minutes: 30, rows }, 5));
  assert.equal(praxisStopped?.[1], '2');
  assert.doesNotMatch(praxisStopped?.[2] ?? '', /Praxis/);
  const old = home({ generated_utc: at(5), cadence_minutes: 30, rows });
  assert.equal(tile(old)?.[1], '–');
  assert.match(old, /Shipru record/);
});

test('components judged by one check count as one fault on Home, not one per component', () => {
  const until = new Date(now.getTime() + 3_600_000);
  const row = (component_id: string, check_id: string) => ({
    lifecycle: 'in-service',
    state: 'attention',
    product: 'Praxis',
    component_id,
    check_id,
  });
  const html = page(
    {
      waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      lines: [],
      components: {
        rows: [row('shipru', 'shipru-metrics'), row('shipru-check', 'shipru-metrics'), row('praxis', 'praxis-metrics')],
        status: 'ok',
        ranAt: now,
        validUntil: until,
      },
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: { praxis: {}, shipru: {}, problem: 'unread' },
      usage: [],
      overnight: { merged: {}, faults: {}, actions: {} },
    },
    now,
  );
  assert.match(html, /2 faults need someone across 3 jobs/);
  assert.match(html, /<b>2<\/b><span>Faults needing someone<\/span><small>3 jobs; /);
});

test("the overnight block never reads 'nothing happened' or zero minutes from a missing or old file, and never counts before 7 PM PT", async () => {
  const { block, since } = await import('../src/overnight.ts');
  // 18:00Z on 12-24 is 10 AM PT, so the night began at 7 PM PT on 12-23 (03:00Z on 12-24).
  assert.equal(new Date(since(now)).toISOString(), '2026-12-24T03:00:00.000Z');
  const fresh = new Date(now.getTime() - 3_600_000).toISOString();
  const night = block(
    {
      merged: {
        generated_utc: fresh,
        rows: [
          { repo: 'o/a', merged_at: '2026-12-24T04:00:00Z' },
          { repo: 'o/a', merged_at: '2026-12-24T02:00:00Z' },
        ],
      },
      faults: {
        generated_utc: fresh,
        rows: [
          { component: 'x', condition: 'c', opened_at: '2026-12-24T05:00:00Z', closed_at: '2026-12-24T06:00:00Z' },
          { component: 'y', condition: 'd', opened_at: '2026-12-24T07:00:00Z', closed_at: '' },
        ],
      },
      actions: {},
    },
    now,
  );
  assert.deepEqual(night.problems, []);
  // Minutes that could not be read are not known, never zero or free.
  assert.match(night.html, /<td>o\/a<\/td><td>1<\/td><td>not known<\/td>/);
  assert.match(night.html, /1 pull request merged/);
  assert.match(night.html, /2 faults opened since .*; 1 still open/);
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  for (const file of [{}, { generated_utc: old, rows: [] }, { generated_utc: fresh }]) {
    const one = block({ merged: file, faults: file, actions: file }, now);
    assert.equal(one.problems.length, 2);
    assert.doesNotMatch(one.html, /No fault opened|None merged/);
  }
  // Just after UTC midnight the record still holds yesterday's minutes: they are not known, never today's.
  const minutes = (start: string): string =>
    block(
      {
        merged: { generated_utc: fresh, rows: [{ repo: 'o/a', merged_at: '2026-12-24T04:00:00Z' }] },
        faults: { generated_utc: fresh, rows: [] },
        actions: { generated_utc: fresh, window: { start }, repositories: [{ repo: 'a', minutes: 7 }] },
      },
      now,
    ).html;
  assert.match(minutes('2026-12-23T00:00:00Z'), /<td>o\/a<\/td><td>1<\/td><td>not known<\/td>/);
  assert.match(minutes('2026-12-24T00:00:00Z'), /<td>o\/a<\/td><td>1<\/td><td>7<\/td>/);
});
