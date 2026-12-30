import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS, page, read } from '../src/crucible.ts';
import type { S3 } from '../src/s3.ts';
import { text as plain } from '../src/text.ts';

const now = new Date('2026-12-24T18:00:00Z');
const key = (day: string) => `${KEYS.orders}${day}.json`;

function store(files: Record<string, string>, failed: string[] = []): S3 {
  return {
    list: async (prefix) =>
      Object.keys(files)
        .filter((one) => one.startsWith(prefix))
        .map((one) => ({ key: one, modified: now })),
    get: async (one) => {
      if (failed.includes(one)) throw new Error('unread');
      const found = files[one];
      if (found === undefined) throw new Error('missing');
      return found;
    },
  };
}

const render = async (files: Record<string, string>, failed: string[] = []) => {
  const s3 = store(files, failed);
  return page(await read(s3, s3), '', now);
};

test('the latest trading day never shows an older key or guesses the heading date from inside the record', async () => {
  const record = (symbol: string, day: string) =>
    JSON.stringify({
      trading_day: day,
      calendar_date: '2026-12-24',
      summary: { n_orders: 1, n_filled: 1 },
      orders: [
        {
          trading_day: day,
          symbol,
          side: 'buy',
          quantity: 10,
          decision_price: 100,
          fill_price: 100.5,
          filled_quantity: 10,
          shortfall_bps: 5,
        },
      ],
    });
  const html = await render({
    [key('2026-12-22')]: record('OLDER', '2026-12-22'),
    [key('2026-12-23')]: record('NEWEST', '2026-12-23'),
  });
  assert.match(html, /<h2>The latest trading day<\/h2>/);
  assert.match(html, /<h3>Orders sent for 2026-12-23<\/h3>/);
  assert.match(
    html,
    /<td[^>]*>2026-12-23<\/td><td>NEWEST<\/td><td>buy<\/td><td>10<\/td><td>100\.00<\/td><td>100\.50<\/td>/,
  );
  assert.doesNotMatch(html, /OLDER/);
  assert.match(plain(html), /## The latest trading day[\s\S]*Orders sent for 2026-12-23/);
});

test('an order row whose trading_day is missing or differs from the key date shows its date as unknown', async () => {
  const html = await render({
    [key('2026-12-23')]: JSON.stringify({
      orders: [
        { symbol: 'MISSING', side: 'buy', quantity: 1 },
        { trading_day: '2026-12-22', symbol: 'DIFFERS', side: 'sell', quantity: 2 },
      ],
    }),
  });
  assert.match(html, /<td[^>]*>unknown<\/td><td>MISSING<\/td>/);
  assert.match(html, /<td[^>]*>unknown<\/td><td>DIFFERS<\/td>/);
  assert.match(html, /<h3>Orders sent for 2026-12-23<\/h3>/);
});

test('a missing or unreadable latest trading day record says the table is not known, never that nothing happened', async () => {
  const missing = await render({});
  assert.match(missing, /Not known: the latest trading day record is missing or could not be read\./);
  assert.doesNotMatch(missing, /No orders were sent/);
  const unread = await render({ [key('2026-12-23')]: '{}' }, [key('2026-12-23')]);
  assert.match(unread, /Not known: the latest trading day record is missing or could not be read\./);
  assert.doesNotMatch(unread, /No orders were sent/);
  const empty = await render({ [key('2026-12-23')]: JSON.stringify({ orders: [] }) });
  assert.match(empty, /No orders were sent for 2026-12-23\./);
});

test('a newest trading day older than 4 calendar days is marked out of date with the reason', async () => {
  const stale = await render({
    [key('2026-12-19')]: JSON.stringify({ trading_day: '2026-12-19', orders: [] }),
  });
  assert.match(stale, /The latest trading day table is out of date: its newest record is for 2026-12-19/);
  assert.match(stale, /more than 4 calendar days ago/);
  const current = await render({
    [key('2026-12-20')]: JSON.stringify({ trading_day: '2026-12-20', orders: [] }),
  });
  assert.doesNotMatch(current, /The latest trading day table is out of date/);
});

test('a key that is not a real calendar date is skipped and counted in a note', async () => {
  const html = await render({
    [key('2026-02-30')]: JSON.stringify({ orders: [{ symbol: 'INVALID' }] }),
    [key('2026-12-23')]: JSON.stringify({ orders: [{ symbol: 'VALID' }] }),
  });
  assert.match(html, /<h3>Orders sent for 2026-12-23<\/h3>/);
  assert.match(html, /Skipped 1 key that is not a real calendar date\./);
  assert.doesNotMatch(html, /INVALID/);
});

test('a script tag in an order symbol is escaped and no S3 link is shown', async () => {
  const html = await render({
    [key('2026-12-23')]: JSON.stringify({ orders: [{ symbol: '<script>alert(1)</script>' }] }),
  });
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.doesNotMatch(html, /href="[^"]*s3/);
});

test('orders are read when only the trading store is configured', async () => {
  const s3 = store({
    [key('2026-12-23')]: JSON.stringify({
      orders: [{ trading_day: '2026-12-23', symbol: 'SOLO', side: 'buy', quantity: 1, filled_quantity: 1 }],
    }),
  });
  const html = page(await read(undefined, s3), '', now);
  assert.match(html, /<h3>Orders sent for 2026-12-23<\/h3>/);
  assert.match(html, /SOLO/);
});

test('an incomplete fill marks its row red while a complete fill marks it green in both views', async () => {
  const html = await render({
    [key('2026-12-23')]: JSON.stringify({
      orders: [
        { trading_day: '2026-12-23', symbol: 'DONE', side: 'buy', quantity: 10, filled_quantity: 10 },
        { trading_day: '2026-12-23', symbol: 'PART', side: 'sell', quantity: 10, filled_quantity: 4 },
      ],
    }),
  });
  assert.match(html, /<td style="background:#d7f5dd">2026-12-23<\/td><td>DONE<\/td>/);
  assert.match(html, /<td style="background:#fdd8d8">2026-12-23<\/td><td>PART<\/td>/);
  const view = plain(html);
  assert.match(view, /\| 2026-12-23 \[GREEN\] \| DONE \|/);
  assert.match(view, /\| 2026-12-23 \[RED\] \| PART \|/);
});

const report = (day: string) => `${KEYS.reports}${day}/attribution.json`;
const weekly = (files: Record<string, string>) => {
  const trading = store(files);
  trading.folders = async (prefix) =>
    Object.keys(files)
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(0, key.lastIndexOf('/') + 1));
  return read(undefined, trading);
};

test('the newest weekly run stays current through the week and turns red at the next Sunday noon UTC', async () => {
  const found = await weekly({
    [report('2026-12-24')]: JSON.stringify({
      trading_day: '2026-12-24',
      generated_utc: '2026-12-26T13:26:16Z',
      grade: 'UNVERIFIED',
      grade_reason: 'Missing prices',
    }),
    [report('2026-12-18')]: '{}',
    [report('acceptance')]: '{}',
    [report('2026-12-32')]: '{}',
  });
  const view = (at: string) => page(found, '', new Date(at));
  const current = view('2026-12-30T12:00:00Z');
  assert.match(current, /<b>2026-12-24<\/b><span>Weekly run<\/span><small>UNVERIFIED: Missing prices<\/small>/);
  assert.match(plain(current), /Weekly run: 2026-12-24 \(UNVERIFIED: Missing prices\) \[GREEN\]/);
  assert.match(plain(view('2027-01-03T11:59:59Z')), /Weekly run: .*\[GREEN\]/);
  assert.match(plain(view('2027-01-03T12:00:00Z')), /Weekly run: .*\[RED\]/);
  assert.match(plain(view('2027-01-04T12:00:00Z')), /Weekly run: .*\[RED\]/);
});

test('a newest attribution.json that is not JSON shows not known with the reason instead of an older run', async () => {
  const found = await weekly({
    [report('2026-12-18')]: JSON.stringify({ generated_utc: '2026-12-20T13:00:00Z', grade: 'VERIFIED' }),
    [report('2026-12-24')]: 'broken input',
  });
  const view = plain(page(found, '', now));
  assert.match(view, /Weekly run: Not known .*attribution.json .*could not be read/);
  assert.doesNotMatch(view, /broken input|VERIFIED/);
});

test('a weekly run without a dated folder, attribution file or valid generation time says what is missing', async () => {
  const view = async (files: Record<string, string>) => plain(page(await weekly(files), '', now));
  assert.match(await view({ [report('acceptance')]: '{}' }), /Weekly run: Not known .*No dated report folder/);
  assert.match(await view({ [`${KEYS.reports}2026-12-18/other.json`]: '{}' }), /Weekly run: Not known .*missing/);
  for (const generated_utc of [undefined, '2026-02-30T12:00:00Z']) {
    assert.match(
      await view({ [report('2026-12-18')]: JSON.stringify({ grade: 'VERIFIED', generated_utc }) }),
      /Weekly run: Not known .*generated_utc/,
    );
  }
});

test('a verified run at Sunday noon shows the folder date and omits the grade reason', async () => {
  const found = await weekly({
    [report('2026-12-18')]: JSON.stringify({
      trading_day: '2026-12-17',
      generated_utc: '2026-12-20T12:00:00Z',
      grade: 'VERIFIED',
      grade_reason: 'All checks passed',
    }),
  });
  assert.match(plain(page(found, '', now)), /Weekly run: 2026-12-18 \(VERIFIED\) \[GREEN\]/);
});

test('a missing grade or required reason never gives a green weekly run or hides a missed week', async () => {
  for (const grade of [undefined, 'UNVERIFIED']) {
    const found = await weekly({
      [report('2026-12-18')]: JSON.stringify({ generated_utc: '2026-12-20T12:00:00Z', grade }),
    });
    assert.match(plain(page(found, '', now)), /Weekly run: .*not known\) \[AMBER, not known\]/);
    assert.match(plain(page(found, '', new Date('2026-12-28T12:00:00Z'))), /Weekly run: .*\[RED\]/);
  }
});
