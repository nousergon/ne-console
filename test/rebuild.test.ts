import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS, read, section } from '../src/rebuild.ts';

const now = new Date('2026-03-05T02:00:00Z');
const written = '2026-03-05T01:00:00Z';
const step = (day: string, name: string, same: number, more: Record<string, unknown> = {}) => ({
  day,
  step: name,
  same,
  differences_count: same ? 0 : 1,
  reason: same ? null : 'weights differ',
  ...more,
});
const evening = (rows: unknown[]) => ({ generated_utc: written, rows });
const daily = (rows: unknown[], ran_at = written) => ({ ran_at, cadence_minutes: 1440, rows });
const none = { rows: [] };

test('a difference ends the days in a row and is listed with its step', () => {
  const rows = ['2026-03-02', '2026-03-03', '2026-03-04'].flatMap((day) => [
    step(day, 'chain', day === '2026-03-02' ? 0 : 1),
    step(day, 'hard-risk', 1),
  ]);
  const page = section({ live: none, evening: evening(rows), scores: none }, now);
  assert.match(page, /2 of 20 days/);
  assert.equal(page.match(/<tr><td>2026-03/g)?.length, 1);
  assert.match(page, /<tr><td>2026-03-02<\/td><td>chain<\/td>/);
});

test('a later run that agrees does not hide the evening run that differed', () => {
  const rows = [
    step('2026-03-03', 'chain', 0),
    step('2026-03-04', 'chain', 1),
    step('2026-03-03', 'chain', 1, { rerun_of: 'first-run' }),
  ];
  const page = section({ live: none, evening: evening(rows), scores: none }, now);
  assert.match(page, /1 of 20 days/);
  assert.match(page, /<tr><td>2026-03-03<\/td><td>chain<\/td>/);
  assert.match(page, /run again since, the same/);
});

test('a missing benchmark reads as not known, never 0%', () => {
  const day = { day: '2026-03-04', worth: 1000000, holdings: 5, total: 0.0123 };
  const page = section({ live: none, evening: evening([]), scores: daily([day]) }, now);
  assert.match(page, /\$1,000,000/);
  assert.match(page, /1\.23%/);
  assert.match(page, /<b>5<\/b>/);
  assert.match(page, /<b>not known<\/b><span>The market since the start/);
  assert.doesNotMatch(page, /\b0(\.0+)?%/);
});

test('an old record of the book shows its reason and no worth, and the evening still shows', () => {
  const day = { day: '2026-03-04', worth: 1000000, holdings: 5, total: 0.0123 };
  const page = section(
    { live: none, evening: evening([step('2026-03-04', 'chain', 1)]), scores: daily([day], '2026-03-01T01:00:00Z') },
    now,
  );
  assert.match(page, /record of its book is out of date/);
  assert.doesNotMatch(page, /1,000,000/);
  assert.match(page, /1 of 20 days/);
});

test('stocks named without what they made so far read as not known, never as no stock', () => {
  const rows = [
    { day: '2026-03-04', worth: 1000000, holdings: 2 },
    { day: '2026-03-04', stock: 'AAA', made: 5 },
    { day: '2026-03-04', stock: 'BBB', made: 7 },
  ];
  const page = section({ live: none, evening: evening([]), scores: daily(rows) }, now);
  assert.match(page, /What 2 of its 2 stocks made so far is not known/);
  assert.doesNotMatch(page, /names no stock/);
});

const quiet = { ...daily([]), findings: [], summary: 'no session today' };

test('an empty live day still shows its summary when the other records cannot be read', async () => {
  const found = await read({
    list: async () => [],
    get: async (key) => {
      if (key === KEYS.live) return JSON.stringify(quiet);
      throw new Error();
    },
  });
  assert.match(section(found, now), /<h2>The last live day<\/h2><p>no session today<\/p>$/);
});

test('each live finding has its own escaped problem line after the summary', () => {
  const live = {
    ...quiet,
    summary: 'differences <today>',
    findings: [{ key: 'orders', detail: 'differ in 2 stocks' }, { key: 'A&B', detail: '<different>' }, {}],
  };
  const page = section({ evening: none, scores: none, live }, now);
  assert.ok(
    page.endsWith(
      '<p>differences &#60;today&#62;</p><p class="problem">orders: differ in 2 stocks</p>' +
        '<p class="problem">A&#38;B: &#60;different&#62;</p><p class="problem">The live finding lacks key, detail.</p>',
    ),
  );
});

test('an unreadable, partial or old live day shows only its reason and leaves the evening and book visible', () => {
  const other = { evening: evening([]), scores: daily([{ day: '2026-03-04', worth: 1000000 }]) };
  for (const [live, reason] of [
    [{}, /could not be read/],
    [{ ...quiet, rows: null }, /lacks rows/],
    [{ ...quiet, ran_at: '2026-03-01T01:00:00Z' }, /is out of date/],
  ] as const) {
    const page = section({ ...other, live }, now);
    assert.match(page, /0 of 20 days/);
    assert.match(page, /\$1,000,000/);
    assert.match(page.split('The last live day</h2>')[1] ?? '', reason);
    assert.doesNotMatch(page, /no session today/);
  }
});

const liveDay = { day: '2026-03-04', orders: 3, today_orders: 4, orders_in_both: 3, shares_off: 5 };
const livePage = (rows: unknown[]) => section({ evening: none, scores: none, live: { ...quiet, rows } }, now);

test('an older day or a stock row cannot supply a missing price comparison', () => {
  const page = livePage([
    { ...liveDay, day: '2026-03-03', better_bps: 10 },
    liveDay,
    { ...liveDay, day: '2026-03-05', stock: 'AAA', better_bps: 20 },
  ]);
  assert.match(page, /3 orders, today&#39;s trader 4, 3 in the same stock and direction/);
  assert.match(page, /<b>5<\/b><span>Shares off from today&#39;s trader/);
  assert.match(page, /<b>not known<\/b><span>Prices against today&#39;s trader/);
});

test("missing orders from today's trader are distinct from zero orders", () => {
  assert.match(livePage([{ ...liveDay, today_orders: undefined }]), /today&#39;s trader left no record/);
  assert.match(livePage([{ ...liveDay, today_orders: 0, orders_in_both: 0 }]), /today&#39;s trader 0, 0 in the same/);
});

test('live prices keep the direction and convert basis points to percent', () => {
  for (const [better_bps, expected] of [
    [-74.7, 'worse by 0.75%'],
    [29.3, 'better by 0.29%'],
    [0, 'the same'],
  ] as const) {
    assert.ok(livePage([{ ...liveDay, better_bps }]).includes(`<b>${expected}</b><span>Prices against`));
  }
});

test('a malformed day and individual stocks cannot stand in for a live day', () => {
  assert.match(livePage([{ day: '2026-02-30' }, { ...liveDay, stock: 'AAA' }]), /live record has no day row/);
});

test('buying and selling the same stock keeps both orders in stock and side order, with none for an absent order', () => {
  const { day } = liveDay;
  const rows = [
    { day, stock: 'BBB', side: 'buy', new_shares: 5, new_price: 12, today_shares: 6, today_price: 12.25 },
    liveDay,
    { day: '2026-03-03', stock: 'AAA', side: 'buy', today_shares: 1, today_price: 19 },
    { day, stock: 'AAA', side: 'sell', new_shares: 10, new_price: 21 },
    { day, stock: 'AAA', side: 'buy', today_shares: 60, today_price: 20.5 },
  ];
  const page = livePage(rows);
  assert.ok(
    page.endsWith(
      '<tbody><tr><td>AAA</td><td>buy</td><td>none</td><td>60</td><td>none</td><td>$20.50</td></tr>' +
        '<tr><td>AAA</td><td>sell</td><td>10</td><td>none</td><td>$21.00</td><td>none</td></tr>' +
        '<tr><td>BBB</td><td>buy</td><td>5</td><td>6</td><td>$12.00</td><td>$12.25</td></tr></tbody></table>',
    ),
  );
});

test('a partial live order or a bad price does not read as no order', () => {
  const rows = [{ day: liveDay.day, stock: 'AAA', side: 'buy', new_price: 10, today_shares: 5, today_price: 'bad' }];
  const page = livePage(rows);
  assert.ok(page.includes('<td>not known</td><td>5</td><td>$10.00</td><td>not known</td>'));
});

test('a live day without stock rows shows no orders table', () => {
  assert.doesNotMatch(livePage([liveDay]), /<table>/);
});
