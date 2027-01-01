import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import figures from '../ne_console/figures.json' with { type: 'json' };
import { serve } from '../src/main.ts';
import { page } from '../src/models.ts';
import type { Json } from '../src/record.ts';
import { page as router, USAGE } from '../src/router.ts';
import type { S3 } from '../src/s3.ts';
import { text, tiles } from '../src/text.ts';
import { METERS } from '../src/usage.ts';

const now = new Date('2026-12-31T12:00:00Z');
const day = (at: number) => `2026-12-${String(at).padStart(2, '0')}`;
const total = (at: number, more: Json = {}) => ({
  day: day(at),
  day_end: `${day(at + 1)}T03:00:00Z`,
  model: 'ALL',
  category: 'ALL',
  source: 'ALL',
  state: 'complete',
  calls: 50,
  calls_unpriced: 0,
  spend_usd: 6,
  ...more,
});
const detail = (at: number, more: Json) => ({
  day: day(at),
  category: 'writer',
  source: 'router',
  app: 'a',
  model: 'paid',
  calls: 20,
  calls_failed: 1,
  spend_usd: 3,
  input_tokens: 4_000_000,
  cached_tokens: 3_000_000,
  output_tokens: 1_000_000,
  ...more,
});
const meter = (at: Date) => ({
  meter: { observed_at: at.toISOString(), stale: false },
  weekly: { used_percent: 64.6, resets_at: '2027-01-02T04:00:00Z' },
});
const usage = (rows: Json[], written = now.toISOString()) => ({ rows, written, daily: {}, models: {} });
const show = (rows: Json[], written?: string) => page(usage(rows, written), [], now);
/** The first table's rows, each as its cells. */
const byModel = (html: string) =>
  (text(html).split('## Who uses')[0] ?? '')
    .split('\n')
    .filter((one) => one.startsWith('| '))
    .slice(2)
    .map((one) => one.slice(2, -2).split(' | '));

const week = [24, 25, 26, 27, 28, 29, 30];
/** Each day: $6 and 10M tokens for `paid` over two callers, 20M tokens for `plan`. */
const two = week.flatMap((at) => [
  total(at),
  detail(at, {}),
  detail(at, { app: 'b', model: 'openai/paid' }),
  detail(at, { model: 'plan', calls: 10, calls_failed: 0, spend_usd: 0, input_tokens: 18e6, output_tokens: 2e6 }),
]);

test('the two tables cannot disagree on a model, and the price counts input, cache reads and output once', () => {
  const html = show([total(23), detail(23, { model: 'too-old' }), ...two]);
  // $42 over 56M input and 14M output is $0.60 for each million.
  assert.deepEqual(byModel(html), [
    ['plan', '70', '0 (0%)', '126.0M', '17%', '14.0M', 'on a plan', 'in the plan'],
    ['paid', '280', '14 (5%)', '56.0M', '75%', '14.0M', '$42.00', '$0.60'],
  ]);
  const callers = text(html).split('## Who uses')[1] ?? '';
  const sums = new Map<string, number[]>();
  for (const line of callers.split('\n').filter((one) => /^\| [ab] /.test(one))) {
    const [, model = '', calls, failed, fresh, cached, output, , spend = ''] = line.slice(2, -2).split(' | ');
    const mine = [calls, failed, fresh, cached, output, spend.replace(/^\$|on a plan/, '')].map((one) =>
      Number.parseFloat(one || '0'),
    );
    sums.set(
      model,
      mine.map((value, index) => value + (sums.get(model)?.[index] ?? 0)),
    );
  }
  assert.deepEqual(Object.fromEntries(sums), { plan: [70, 0, 105, 21, 14, 0], paid: [280, 14, 14, 42, 14, 42] });
});

test('a call without a price or a token count cannot give a wrong price for each million', () => {
  const rate = (more: Json) => byModel(show([total(30), detail(30, {}), detail(30, { source: 'trace', ...more })]))[0];
  assert.deepEqual(rate({ spend_usd: null })?.slice(-2), ['$3.00 + 20 unpriced', 'not known']);
  assert.deepEqual(rate({ output_tokens: null })?.slice(-5), ['4.0M+', '75%', '1.0M+', '$6.00', 'not known']);
  // Calls that failed and cost nothing used no tokens, so they don't hide the price.
  const failed = { calls_failed: 20, spend_usd: null, input_tokens: null, output_tokens: null };
  assert.deepEqual(rate(failed)?.slice(-2), ['$3.00', '$0.60']);
});

test('a model whose every call failed is red, and four failures are too few to say so', () => {
  const none = { spend_usd: 0, input_tokens: 0, cached_tokens: 0, output_tokens: 0 };
  const rows = byModel(
    show([
      total(30),
      detail(30, { ...none, model: 'down', calls: 30, calls_failed: 30 }),
      detail(30, { ...none, model: 'small', calls: 4, calls_failed: 4 }),
    ]),
  );
  assert.deepEqual(rows, [
    ['down [RED]', '30', '30 (100%)', '0.0M', '–', '0.0M', '$0.00', '–'],
    ['small', '4', '4 (100%)', '0.0M', '–', '0.0M', '$0.00', '–'],
  ]);
});

test('an old, unread or empty record gives its reason in every tile and table, never a zero', () => {
  const unread = { ...usage([]), problem: 'The model usage table could not be read.' };
  for (const [found, reason] of [
    [usage(two, '2026-12-01T00:00:00Z'), /The model usage table is out of date/g],
    [unread, /The model usage table could not be read/g],
    [usage([total(30, { state: 'partial' })]), /The model usage table has no complete day/g],
  ] as const) {
    const html = page(found, [{ name: 'Claude', found: {} }], now);
    assert.deepEqual(
      tiles(html).map((tile) => tile.value),
      ['not known', 'not known', 'not known'],
    );
    // The problem line, the two usage tiles and the two tables.
    assert.equal(html.match(reason)?.length, 5);
    assert.match(html, /The Claude meter could not be read\./);
  }
});

test('fewer than seven complete days are counted in both headings, and a day without a total is not zero', () => {
  const html = show([total(29), total(30, { spend_usd: null }), total(31, { state: 'partial' }), detail(30, {})]);
  assert.equal(html.match(/, last 2 complete days<\/h2>/g)?.length, 2);
  assert.deepEqual(
    tiles(html).map((tile) => tile.value),
    ['not known', '100'],
  );
});

test('the daily check works out the same spend and calls as the tiles', () => {
  const rows = [total(23, { calls: 999 }), ...two, total(31, { state: 'partial' })];
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE usage(j)');
    for (const row of rows) db.prepare('INSERT INTO usage VALUES (?)').run(JSON.stringify(row));
    const checked = figures.figures
      .filter((one) => one.page === 'models' && one.sql)
      .map((one) => Object.values(db.prepare(one.sql ?? '').get() ?? {})[0]);
    assert.deepEqual(checked, [42, 350]);
    assert.deepEqual(
      tiles(show(rows)).map((tile) => tile.value),
      ['$42.00', '350'],
    );
  } finally {
    db.close();
  }
});

test('the text view shows each plan and the same figures, and the Router page has neither table', async () => {
  const at = new Date();
  const ago = (days: number) => new Date(at.getTime() - days * 86_400_000).toISOString();
  const moved = two.map((row) => ({ ...row, day: ago(31 - Number(row.day.slice(8))).slice(0, 10), day_end: ago(0) }));
  const files: Record<string, Json> = { [USAGE]: { generated_utc: at.toISOString(), rows: moved } };
  for (const [, key] of METERS) files[key] = meter(at);
  const s3: S3 = {
    get: async (key) => JSON.stringify(files[key] ?? {}),
    list: async () => [],
    folders: async () => [],
  };
  const server = serve(() => {}, '', { s3, sources: {} });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as AddressInfo;
    const body = await (await fetch(`http://127.0.0.1:${port}/text/models`)).text();
    assert.match(body, /- Claude week used: 65% \(resets .*\n- Codex week used: 65%/);
    assert.match(body, /- Spend, last 7 complete days: \$42\.00 .*\n- Model calls, last 7 complete days: 350 /);
    assert.ok(body.includes('| paid | 280 | 14 (5%) | 56.0M | 75% | 14.0M | $42.00 | $0.60 |'));
    assert.match(body, /## Who uses which model, last 7 complete days/);
  } finally {
    server.close();
  }
  const old = router(usage(two), '', now);
  assert.match(old, /By kind of work/);
  assert.doesNotMatch(old, /By model|Who uses which model/);
});
