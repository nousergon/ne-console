import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { OWN, serve } from '../src/main.ts';
import { page } from '../src/models.ts';
import type { Json } from '../src/record.ts';
import { USAGE } from '../src/router.ts';
import { text } from '../src/text.ts';
import type { Read as Wiki } from '../src/wiki.ts';

const now = new Date('2026-12-20T12:00:00Z');
const date = (day: number) => `2026-12-${String(day).padStart(2, '0')}`;
const total = (day: number, calls: number, more: Json = {}): Json => ({
  day: date(day),
  day_end: `${date(day + 2)}T03:00:00Z`,
  model: 'ALL',
  category: 'ALL',
  source: 'ALL',
  state: 'complete',
  calls,
  ...more,
});
const row = (day: number, more: Json = {}): Json => ({
  day: date(day),
  day_end: `${date(day + 2)}T03:00:00Z`,
  app: 'a',
  model: 'paid',
  category: 'writer',
  source: 'router',
  calls: 10,
  calls_failed: 1,
  calls_unpriced: 0,
  input_tokens: 3_000_000,
  cached_tokens: 1_000_000,
  output_tokens: 1_000_000,
  spend_usd: 6,
  ...more,
});
const show = (rows: Json[], written: string | undefined = now.toISOString()) =>
  text(page({ rows, ...(written ? { written } : {}), daily: {}, models: {} }, {}, { problem: '' }, now));
/** The cells of one day's only model. */
const cells = (...rows: Json[]) =>
  show([total(18, rows.length * 10), ...rows.map((more) => row(18, more))])
    .split('\n')
    .find((line) => line.startsWith('| paid'));

const two = [
  total(18, 35),
  row(18),
  row(18, { model: 'flat', calls: 20, calls_failed: 0, calls_unpriced: 0, spend_usd: 0 }),
  row(18, { app: 'probe', calls: 5 }),
  total(17, 10),
  row(17, { model: 'openai/paid', calls_failed: 0, calls_unpriced: 0, cached_tokens: 2_000_000, spend_usd: 10 }),
];
const table = [
  '| Model | Calls | Failed | Input | Share from cache | Output | Spend | Spend per 1M tokens |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| paid | 20 | 1 | 6,000,000 | 50.0% | 2,000,000 | $16.00 | $2.00 |',
  '| flat | 20 | 0 | 3,000,000 | 33.3% | 1,000,000 | in the plan | in the plan |',
].join('\n');

test('a wrong sum, a split model name or a test call cannot change a cell', () => {
  const out = show(two);
  assert.ok(out.includes(`## What each model used and cost, last 2 complete days\n${table}\nTest calls: 5 on 1 model`));
  assert.match(out, /## Who uses which model, last 2 complete days\n.*\| a \| flat \| 20 \|/s);
});

test('a row without its output count cannot give a partial output or price per token', () => {
  assert.equal(
    cells({}, { output_tokens: undefined }),
    '| paid | 20 | 2 | 6,000,000 | 33.3% | not known | $12.00 | not known |',
  );
});

test('a day whose rows miss calls of its total is left out and named by its end', () => {
  const out = show([...two, total(16, 11), row(16)]);
  assert.ok(out.includes(table));
  assert.match(out, /Left out: the day ending 2026-12-17 \(its rows do not add up to its total\)\./);
});

test('a missing, impossible or unpriced figure never reads as a number', () => {
  for (const more of [
    { calls_unpriced: undefined },
    { calls_unpriced: 1 },
    { calls_unpriced: 1, calls_failed: undefined },
    { spend_usd: undefined },
    { spend_usd: -1 },
  ])
    assert.match(cells({}, more) ?? '', /\| 2,000,000 \| not known \| not known \|$/, JSON.stringify(more));
  assert.match(cells({ calls_failed: 11 }) ?? '', /\| 10 \| not known \|/);
  assert.match(cells({ cached_tokens: 3_000_001 }) ?? '', /\| 3,000,000 \| not known \| 1,000,000 \|/);
  assert.match(
    cells({ input_tokens: 0, cached_tokens: 0, output_tokens: 0 }) ?? '',
    /\| 0 \| not known \| 0 \| \$6\.00 \| not known \|$/,
  );
});

test('a model with only failed calls without a price is not called in the plan', () => {
  assert.match(cells({ calls_failed: 10, calls_unpriced: 10, spend_usd: 0 }) ?? '', /\| \$0\.00 \| \$0\.00 \|$/);
});

test('only the seven newest good days are summed, and every newer bad or absent day is named', () => {
  const good = [4, 5, 6, 7, 8, 9, 12, 13].flatMap((day) => [total(day, 10), row(day)]);
  const out = show([
    ...good,
    total(3, 99),
    total(10, 10, { state: 'partial' }),
    row(10),
    row(14),
    { ...total(18, 10), day: '2026-12-32', day_end: undefined },
  ]);
  assert.match(out, /last 7 complete days\n/);
  assert.match(out, /\| paid \| 70 \|/);
  assert.ok(
    out.includes(
      'Left out: the day of 2026-12-32 (not a real date); the day ending 2026-12-15 (no total); ' +
        'the day of 2026-12-11 (no rows); the day ending 2026-12-11 (not complete).\n',
    ),
  );
});

test('a date the calendar lacks is not taken for a day', () => {
  const day = { day: '2026-11-31' };
  const out = show([...two, total(1, 10, day), row(1, day)]);
  assert.ok(out.includes(table));
  assert.match(out, /\(not a real date\)/);
});

test('an old, undated or unusable record gives its reason and no table', () => {
  assert.match(show(two, '2026-12-01T12:00:00Z'), /The model usage table is out of date/);
  assert.match(show(two, 'never'), /does not say when it was written/);
  assert.match(show([total(18, 3)]), /no complete day that can be used\.\nLeft out: the day ending 2026-12-19/);
  const undated = show([total(18, 10, { day: undefined }), row(18, { day: undefined })]);
  assert.match(undated, /no complete day that can be used\.\nLeft out: the day ending 2026-12-19 \(not a real date\)/);
  for (const out of [show(two, '2026-12-01T12:00:00Z'), show([total(18, 3)]), undated]) assert.doesNotMatch(out, /\|/);
});

const review = { table: 'review', whose: 'own', first: true, writer: 'a', reviewer: 'b', level: 2, refused: false };

test('finished work and first reviews show without a usage table, and an old Shipru record says so instead', () => {
  const ended = now.toISOString();
  const rows = [
    { ...review, at: ended },
    { table: 'issue', item: 'a#1', stage: 'landed', ended, writer: 'a', usd: 2, unknown_cost: 0 },
  ];
  const view = (generated_utc: string) =>
    text(page({ rows: [], daily: {}, models: {} }, { generated_utc, rows }, { problem: '' }, now));
  assert.match(
    view(now.toISOString()),
    /model usage table does not say.*\| a \| 1 \| 1 \(100%\) \| \$2\.00 \| \$2\.00 \|.*\| a \| – \| 1 of 1 \|.*\| b \| 1 \| 0 of 1 \| 0 \| – \|/s,
  );
  const old = view('2026-12-20T10:00:00Z');
  assert.match(old, /Finished work and reviews are not known\. The Shipru record is out of date/);
  assert.doesNotMatch(old, /\|/);
});

const snapshot = (body: string | undefined, updated = '2026-12-19', made = now.getTime()) => {
  const entry = { path: 'experts/neo/models.md', name: 'Models', description: '', updated };
  return { commit: 'abcdef0', made, pages: new Map(body === undefined ? [] : [[entry.path, { ...entry, body }]]) };
};
const advice = (wiki: Wiki) => {
  const html = page({ rows: [], daily: {}, models: {} }, {}, wiki, now);
  // It is the first block.
  return /^<p class="note">Every [^<]*<\/p>(<h2>What to use for what<\/h2>.*?)<[^>]*>The model usage/s.exec(html)?.[1];
};

test("Neo's advice becomes markup, loses its lines, or stands below the tables", () => {
  const html = advice(snapshot('Use <b>small</b>\n  for a & b.\n'));
  assert.equal(
    html,
    '<h2>What to use for what</h2><p class="note">Written by Neo, updated December 19</p>' +
      '<pre>\nUse &#60;b&#62;small&#60;/b&#62;\n  for a &#38; b.\n</pre>',
  );
});

test('advice that is missing, old or without a date reads as current', () => {
  const cases = [
    [snapshot(undefined), "Neo hasn't written this yet."],
    [{ problem: 'The wiki is not known: unread.' }, "Neo's advice is not known. The wiki is not known: unread."],
    [
      snapshot('x', '2026-12-19', now.getTime() - 4 * 3_600_000),
      'not known. The wiki is out of date: the snapshot is older than 3 hours.',
    ],
    [snapshot('x', '2026-12-10'), 'Written by Neo, updated December 10 x'],
    [snapshot('x', '2026-12-09'), 'Written by Neo, updated December 9, may be out of date x'],
    [snapshot('x', '2026-12-10T02:00:00Z'), 'Written by Neo, updated December 9, may be out of date x'],
    [snapshot('x', '2026-12-23'), 'Written by Neo, date not known x'],
    [snapshot('x', '2026-02-30'), 'Written by Neo, date not known x'],
    [snapshot('x', ''), 'Written by Neo, date not known x'],
  ] as const;
  for (const [wiki, says] of cases)
    assert.ok(
      text(advice(wiki) ?? '')
        .replace(/\s+/g, ' ')
        .includes(says),
      says,
    );
});

test('first reviews and models are on the Models page and are gone from the Shipru page', async () => {
  const at = new Date();
  const stored = JSON.stringify({
    generated_utc: at,
    rows: [
      { ...review, at },
      { table: 'model', model: 'alpha' },
    ],
  });
  const s3 = { list: async () => [], get: async (key: string) => (key === 'shipru.json' ? stored : '{}') };
  const view = async (slug: string) =>
    text((await OWN[slug]?.({ s3, sources: { shipru: 'shipru.json' } }, at, () => {}, new URLSearchParams())) ?? '');
  assert.match(await view('models'), /How often each writer's work passes.*\| a \| – \| 1 of 1 \|/s);
  const shipru = await view('shipru');
  assert.doesNotMatch(shipru, /How often each writer|## Models|alpha/);
  assert.match(shipru, /Which writer and reviewer pairs/);
});

test('the text view shows the table from the stored record, and the reason when it cannot be read', async () => {
  let stored = JSON.stringify({ rows: two, generated_utc: new Date().toISOString() });
  const s3 = { list: async () => [], get: async (key: string) => (key === USAGE ? stored : '{}') };
  for (const expected of [table, 'The model usage table could not be read.']) {
    const server = serve(() => {}, '', { s3, sources: {} });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/text/models`;
      assert.ok((await (await fetch(url)).text()).includes(expected));
    } finally {
      server.close();
    }
    stored = 'not json';
  }
});
