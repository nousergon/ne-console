import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TONE, type Tone } from '../src/blocks.ts';
import { MINUTES } from '../src/costs.ts';
import { merges, type Parts, page } from '../src/home.ts';
import { OWN } from '../src/main.ts';
import { judge } from '../src/now.ts';
import { MERGED } from '../src/overnight.ts';
import type { S3 } from '../src/s3.ts';

const now = new Date('2026-12-24T18:00:00Z');

test('Home shows paid minutes overnight without reading the record twice', async () => {
  let reads = 0;
  const s3: S3 = {
    list: async () => [],
    async get(key) {
      if (key === MINUTES) {
        reads++;
        return JSON.stringify({
          generated_utc: now,
          window: { start: '2026-12-24T00:00:00Z' },
          repositories: [{ repo: 'a', minutes: 7 }],
        });
      }
      if (key === MERGED) return JSON.stringify({ generated_utc: now, rows: [{ repo: 'o/a', merged_at: now }] });
      throw new Error('S3 answered 404');
    },
  };
  assert.ok(OWN.home);
  const html = await OWN.home({ s3, sources: {} }, now, () => {}, new URLSearchParams());
  assert.equal(reads, 1);
  assert.match(html, /<td>o\/a<\/td><td>1<\/td><td>7<\/td>/);
});

const unread = { rows: [], unread: 'The record could not be read.' };
const homeWith = (waiting: Parts['waiting'], components: Parts['components'] = unread) =>
  page(
    {
      waiting,
      lines: [],
      components,
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      shipru: {},
      usage: [],
      overnight: { merged: {}, faults: {}, actions: {} },
    },
    now,
  );

test('home never says nothing waits or nothing is broken when its records could not be read', () => {
  const html = homeWith(unread);
  assert.doesNotMatch(html, /nothing waits for you|no job is failing|inside budget/);
  assert.match(html, /the asks could not be read/);
  assert.match(html, /the table of jobs is not known/);
  assert.match(html, /spend is not known/);
});

const queue = {
  status: 'attention',
  summary: 'Missing <sentence>',
  ranAt: now,
  validUntil: now,
  rows: [
    { kind: 'ask', item: 'a#1', title: 'First', url: 'https://github.com/o/a/issues/1', say: 'Check the date' },
    { kind: 'ask', item: 'a#2', title: 'Second', url: 'https://github.com/o/a/issues/2' },
  ],
};

test('a late merge list cannot hide a stuck landing on the next refresh', () => {
  const pull = 'https://github.com/o/r/pull/1';
  const waiting = { ...queue, rows: [{ kind: 'merge', url: pull }] };
  const rows = [
    { table: 'feed', worker: 'ok' },
    { table: 'issue', ended: null, stage: 'landing', stage_minutes: 300, pull },
  ];
  const found = { configured: true, shipru: { report: { ran_at: now.toISOString(), rows } } };
  const state = (at: Date) => judge(found, at, merges(waiting, at))[0]?.state;
  assert.equal(state(now), 'Waits for you');
  assert.equal(state(new Date(now.getTime() + 1)), 'Stuck');
});

test('one missing sentence hides the whole queue or makes its count unknown', () => {
  const html = homeWith(queue);
  assert.match(html, /2 asks wait for you/);
  assert.doesNotMatch(html, /the asks could not be read/);
  assert.match(
    html,
    /Its check has a remark: Missing &#60;sentence&#62;.*<table>.*Check the date.*Second<\/a> \(no sentence yet\)/,
  );
});

test('Home shows or counts rows after an error, a mismatched run, a failed read or expiry', () => {
  for (const change of [
    { status: 'error' },
    { status: 'from another run' },
    { unread: 'Read failed' },
    { validUntil: new Date(now.getTime() - 1) },
  ]) {
    const html = homeWith({ ...queue, ...change });
    assert.match(html, /the asks could not be read/);
    assert.doesNotMatch(html, /Check the date|Second|asks wait for you|Its check has a remark/);
  }
});

const jobs = (rows: Parts['components']['rows']) =>
  homeWith(unread, { rows, status: 'ok', ranAt: now, validUntil: now });
const good = { lifecycle: 'in-service', state: 'ok', product: 'Gen', component_id: 'gen' };
const faults = (html: string, tone: Tone, value: string) =>
  assert.ok(html.includes(`background:${TONE[tone]}"><b>${value}</b><span>Faults needing someone</span>`));

test('an empty current table cannot give Home a green zero', () => {
  const html = jobs([]);
  assert.match(html, /the table of jobs is not known/);
  assert.doesNotMatch(html, /no job is failing/);
  faults(html, 'unknown', '–');
});

test('a missing lifecycle cannot hide a fault on Home', () => {
  const html = jobs([{ component_id: 'a', state: 'error' }]);
  faults(html, 'bad', '1');
  assert.doesNotMatch(html, /1 more jobs with no reading/);
  assert.match(html, /a \(no lifecycle\)/);
});

test('a working job cannot turn another job with no lifecycle green', () => {
  faults(jobs([good, { component_id: 'a', state: 'ok' }]), 'unknown', '0');
});

test('working jobs in service still give Home a green zero', () => {
  const html = jobs([good]);
  assert.match(html, /no job is failing/);
  faults(html, 'good', '0');
});

test('home does not say no component needs someone while one cannot be told', () => {
  const html = jobs([{ ...good, state: 'unknown' }]);
  assert.doesNotMatch(html, /no job is failing/);
  assert.match(html, /1 have no reading yet/);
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

test("Home's night tile counts Shipru's landings, idle stretch and open reviews from a current record only", () => {
  const until = new Date(now.getTime() + 3_600_000);
  const at = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const run = (stage: string, taken: number, ended?: number) => ({
    table: 'issue',
    stage,
    taken: at(taken),
    ...(ended === undefined ? {} : { ended: at(ended) }),
  });
  const home = (shipru: Record<string, unknown>) =>
    page(
      {
        waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
        lines: [],
        components: { rows: [], status: 'ok', ranAt: now, validUntil: until },
        trading: { reconciliations: [], champions: [], problems: [] } as never,
        costs: { ledger: {}, minutes: {}, problem: 'unread' },
        shipru,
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
  assert.equal(fresh?.[1], '2');
  assert.match(fresh?.[2] ?? '', /^Shipru 2; Shipru idle 10 h at most, from .*; 1 in review, the oldest 1 h$/);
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
      shipru: {},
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

test('unreadable times cannot make Overnight say no fault opened or no pull request merged', async () => {
  const { block } = await import('../src/overnight.ts');
  const generated_utc = now.toISOString();
  const faults = { generated_utc, rows: [{ component: 'x' }] };
  const merged = { generated_utc, rows: [{ merged_at: '2026-02-30T12:00:00Z' }] };
  const night = block({ faults, merged, actions: {} }, now);
  assert.deepEqual(night.problems, [
    '1 of 1 recent faults have no readable time and are left out.',
    '1 of 1 merged pull requests have no readable time and are left out.',
  ]);
  assert.doesNotMatch(night.html, /No fault opened|None merged|0 faults opened|0 pull requests merged/);
  assert.match(night.html, /Faults<\/h3><p>Not known:/);
  assert.match(night.html, /Merged<\/h3><p>Not known:/);

  const pull = { repo: 'o/a', merged_at: generated_utc };
  const mixed = block(
    {
      faults: {
        generated_utc,
        rows: [...faults.rows, { opened_at: '2026-12-24T04:00:00Z', closed_at: generated_utc }],
      },
      merged: { generated_utc, rows: [...merged.rows, pull, pull, { merged_at: '2026-12-24T02:00:00Z' }] },
      actions: {},
    },
    now,
  );
  assert.deepEqual(mixed.problems, [
    '1 of 2 recent faults have no readable time and are left out.',
    '1 of 4 merged pull requests have no readable time and are left out.',
  ]);
  assert.match(mixed.html, /Among rows with readable times, 1 fault opened since .*; 0 still open/);
  assert.match(mixed.html, /Among rows with readable times, 2 pull requests merged/);
  assert.match(mixed.html, /<td>o\/a<\/td><td>2<\/td>/);
});

test('bad Actions minutes cannot read as zero and an unlisted repository cannot be assumed public', async () => {
  const { block } = await import('../src/overnight.ts');
  const generated_utc = now.toISOString();
  const bad = [undefined, null, 'x', -1, '7', Infinity].map((minutes, i) => ({ repo: String(i), minutes }));
  const repositories = [...bad, { repo: 'zero', minutes: 0 }, { repo: 'rounded', minutes: 2.6 }];
  const rows = [...repositories, { repo: 'absent' }].map(({ repo }) => ({
    repo: `o/${repo}`,
    merged_at: generated_utc,
  }));
  const night = block(
    {
      faults: { generated_utc, rows: [] },
      merged: { generated_utc, rows },
      actions: { generated_utc, window: { start: '2026-12-24T00:00:00Z' }, repositories },
    },
    now,
  );
  for (const { repo } of bad) {
    assert.ok(night.html.includes(`<td>o/${repo}</td><td>1</td><td>not known</td>`));
  }
  assert.match(night.html, /<td>o\/zero<\/td><td>1<\/td><td>0<\/td>/);
  assert.match(night.html, /<td>o\/rounded<\/td><td>1<\/td><td>3<\/td>/);
  assert.match(night.html, /<td>o\/absent<\/td><td>1<\/td><td>none recorded<\/td>/);
  assert.match(night.html, /a public repository runs free and has no row/);
});
