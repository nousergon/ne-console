import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS, WEIGHT_CHART_BOOKS, WEIGHT_CHART_TARGETS, page, read } from '../src/crucible.ts';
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
    folders: async (prefix) => [
      ...new Set(
        Object.keys(files)
          .filter((one) => one.startsWith(prefix) && one.indexOf('/', prefix.length) !== -1)
          .map((one) => one.slice(0, one.indexOf('/', prefix.length) + 1)),
      ),
    ],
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
const weeklyView = async (files: Record<string, string>, at: Date = now) =>
  page(await read(undefined, store(files)), '', at);

test('the newest Saturday weekly run stays current until the next Sunday noon UTC', async () => {
  const found = await read(
    undefined,
    store({
      [report('2026-12-24')]: JSON.stringify({
        trading_day: '2026-12-23',
        generated_utc: '2026-12-26T13:26:16Z',
        grade: 'UNVERIFIED',
        grade_reason: 'Missing prices',
      }),
      [report('2026-12-18')]: '{}',
      [report('acceptance')]: '{}',
      [report('2026-12-32')]: '{}',
    }),
  );
  const view = (at: string) => page(found, '', new Date(at));
  const current = view('2026-12-30T12:00:00Z');
  assert.match(current, /<b>2026-12-24<\/b><span>Weekly run<\/span><small>UNVERIFIED: Missing prices<\/small>/);
  assert.match(plain(current), /Weekly run: 2026-12-24 \(UNVERIFIED: Missing prices\) \[GREEN\]/);
  assert.match(plain(view('2027-01-03T11:59:59Z')), /Weekly run: .*\[GREEN\]/);
  assert.match(plain(view('2027-01-03T12:00:00Z')), /Weekly run: .*\[RED\]/);
  assert.match(plain(view('2027-01-04T12:00:00Z')), /Weekly run: 2026-12-24 .*\[RED\]/);
});

test('a newest attribution.json that is not JSON shows not known with the reason instead of an older run', async () => {
  const view = plain(
    await weeklyView({
      [report('2026-12-18')]: JSON.stringify({ generated_utc: '2026-12-20T13:00:00Z', grade: 'VERIFIED' }),
      [report('2026-12-24')]: 'broken input',
    }),
  );
  assert.match(view, /Weekly run: Not known .*attribution\.json .*could not be read/);
  assert.doesNotMatch(view, /broken input|VERIFIED/);
});

test('a weekly run without a dated folder, attribution file or valid generation time says what is missing', async () => {
  assert.match(plain(await weeklyView({ [report('acceptance')]: '{}' })), /Weekly run: Not known .*No dated report/);
  assert.match(
    plain(await weeklyView({ [`${KEYS.reports}2026-12-18/other.json`]: '{}' })),
    /Weekly run: Not known .*attribution\.json is missing/,
  );
  for (const generated_utc of [undefined, '2026-02-30T12:00:00Z']) {
    const view = plain(await weeklyView({ [report('2026-12-18')]: JSON.stringify({ generated_utc }) }));
    assert.match(view, /Weekly run: Not known .*generated_utc/);
  }
});

test('a verified weekly run shows the grade but not its reason', async () => {
  const view = plain(
    await weeklyView({
      [report('2026-12-18')]: JSON.stringify({
        generated_utc: '2026-12-20T12:00:00Z',
        grade: 'VERIFIED',
        grade_reason: 'All checks passed',
      }),
    }),
  );
  assert.match(view, /Weekly run: 2026-12-18 \(VERIFIED\) \[GREEN\]/);
});

const reconKey = (day: string) => `${KEYS.reconciliations}${day}.json`;

test('the newest reconciliation and its breaks are headed by its key date and older keys are not shown', async () => {
  const html = await render({
    [reconKey('2026-12-22')]: JSON.stringify({
      trading_day: '2026-12-22',
      clean: false,
      discrepancies: [{ instrument: 'OLDER', asset_class: 'equity', field: 'quantity', side: 'broker', difference: 1 }],
    }),
    [reconKey('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-23',
      clean: false,
      n_matched: 3,
      n_comparable: 4,
      cash_residual_usd: 12,
      discrepancies: [{ instrument: 'AAPL', asset_class: 'equity', field: 'quantity', side: 'broker', difference: 5 }],
    }),
  });
  assert.match(html, /<h3>Did our books match the broker for 2026-12-23<\/h3>/);
  assert.match(html, /<td[^>]*>2026-12-23<\/td><td>did not match<\/td><td>3 of 4<\/td><td>\$12<\/td>/);
  assert.match(html, /<td[^>]*>AAPL<\/td><td>equity<\/td><td>quantity<\/td><td>broker<\/td><td>5<\/td>/);
  assert.doesNotMatch(html, /OLDER/);
});

test('a reconciliation whose trading_day is missing or differs from its key date shows its date as unknown', async () => {
  const missing = await render({
    [reconKey('2026-12-23')]: JSON.stringify({ clean: true, discrepancies: [] }),
  });
  assert.match(missing, /<h3>Did our books match the broker for 2026-12-23<\/h3>/);
  assert.match(missing, /<td[^>]*>unknown<\/td><td>matched<\/td>/);
  const differs = await render({
    [reconKey('2026-12-23')]: JSON.stringify({ trading_day: '2026-12-22', clean: true, discrepancies: [] }),
  });
  assert.match(differs, /<h3>Did our books match the broker for 2026-12-23<\/h3>/);
  assert.match(differs, /<td[^>]*>unknown<\/td><td>matched<\/td>/);
});

test('no breaks reads as matched only when the reconciliation record says it matched', async () => {
  const matched = await render({
    [reconKey('2026-12-23')]: JSON.stringify({ trading_day: '2026-12-23', clean: true, discrepancies: [] }),
  });
  assert.match(matched, /Matched: no breaks in the reconciliation record\./);
  const differs = await render({
    [reconKey('2026-12-23')]: JSON.stringify({ trading_day: '2026-12-23', clean: false, discrepancies: [] }),
  });
  assert.doesNotMatch(differs, /Matched: no breaks/);
  assert.match(differs, /No breaks listed, but the record does not confirm a clean reconciliation\./);
  const silent = await render({
    [reconKey('2026-12-23')]: JSON.stringify({ trading_day: '2026-12-23', discrepancies: [] }),
  });
  assert.doesNotMatch(silent, /Matched: no breaks/);
  assert.match(silent, /<td[^>]*>2026-12-23<\/td><td>unknown<\/td>/);
});

test('a missing or unreadable reconciliation record says not known, never matched', async () => {
  const missing = await render({});
  assert.match(missing, /Not known: the newest reconciliation record is missing or could not be read\./);
  assert.doesNotMatch(missing, /Matched: no breaks|>matched</);
  const unread = await render({ [reconKey('2026-12-23')]: '{}' }, [reconKey('2026-12-23')]);
  assert.match(unread, /Not known: the newest reconciliation record for 2026-12-23 could not be read\./);
  assert.doesNotMatch(unread, /Matched: no breaks|>matched</);
});

test('a script tag in a reconciliation instrument is escaped and no S3 link is shown', async () => {
  const html = await render({
    [reconKey('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-23',
      clean: false,
      discrepancies: [
        {
          instrument: '<script>alert(1)</script>',
          asset_class: 'equity',
          field: 'quantity',
          side: 'broker',
          difference: 1,
        },
      ],
    }),
  });
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.doesNotMatch(html, /href="[^"]*s3/);
});

test('a newest reconciliation older than 4 calendar days is marked out of date with the reason', async () => {
  const stale = await render({
    [reconKey('2026-12-19')]: JSON.stringify({ trading_day: '2026-12-19', clean: true, discrepancies: [] }),
  });
  assert.match(stale, /The latest reconciliation table is out of date: its newest record is for 2026-12-19/);
  assert.match(stale, /more than 4 calendar days ago/);
  const current = await render({
    [reconKey('2026-12-20')]: JSON.stringify({ trading_day: '2026-12-20', clean: true, discrepancies: [] }),
  });
  assert.doesNotMatch(current, /The latest reconciliation table is out of date/);
});

test('a reconciliation key that is not a real calendar date is skipped and counted in a note', async () => {
  const html = await render({
    [reconKey('2026-02-30')]: JSON.stringify({
      trading_day: '2026-02-30',
      clean: false,
      discrepancies: [{ instrument: 'INVALID' }],
    }),
    [reconKey('2026-12-23')]: JSON.stringify({ trading_day: '2026-12-23', clean: true, discrepancies: [] }),
  });
  assert.match(html, /<h3>Did our books match the broker for 2026-12-23<\/h3>/);
  assert.match(html, /Skipped 1 key that is not a real calendar date\./);
  assert.doesNotMatch(html, /INVALID/);
});

test('returns by window keep every benchmark in label order and show dashes for missing cells', async () => {
  const html = await render({
    [KEYS.perf]: JSON.stringify({
      generated_at: now,
      benchmark_labels: { vs_spy: 'S&P 500 (SPY)', vs_iwm: 'Russell 2000 (IWM)', vs_new: '<script>' },
      windows: [
        { cells: { absolute: { return_pct: 5 }, vs_iwm: { benchmark_pct: 7.5 }, vs_spy: { benchmark_pct: 3 } } },
        { cells: { absolute: { return_pct: 4 }, vs_spy: { benchmark_pct: 3 }, vs_new: { benchmark_pct: 0 } } },
      ],
    }),
  });
  assert.match(
    html,
    /S&#38;P 500 \(SPY\)<\/th><th>Ahead by<\/th><th>Russell 2000 \(IWM\)<\/th><th>Ahead by<\/th><th>&#60;script&#62;<\/th><th>Ahead by<\/th><th>Status/,
  );
  assert.ok(html.includes('<td>+5.0%</td><td>+3.0%</td><td>+2.0 pts</td><td>+7.5%</td><td>-2.5 pts</td>'));
  assert.ok(
    html.includes('<td>+4.0%</td><td>+3.0%</td><td>+1.0 pts</td><td>–</td><td>–</td><td>0.0%</td><td>+4.0 pts</td>'),
  );
});

test('returns by window are not known without benchmark_labels', async () => {
  const html = await render({
    [KEYS.perf]: JSON.stringify({ generated_at: now, windows: [{ cells: { absolute: { return_pct: 5 } } }] }),
  });
  assert.match(html, /Returns by window<\/h2><p>Not known: benchmark labels/);
});

const bookKey = (day: string) => `${KEYS.books}${day}.json`;
const book = (day: string, rows: unknown[]) =>
  JSON.stringify({ session_date: day, built_at_et: `${day} 09:33:00 ET`, rows });
const weightRow = (ticker: string, weight: number, action = 'buy') => ({
  ticker,
  action,
  target_weight_pct: weight,
  sector_label: 'Tech',
  weight_change_pct: 0,
});

test('target weight by day shows the current ten largest targets over the last 20 order books', async () => {
  const days = Array.from({ length: 20 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const rows = (day: string, count: number) =>
    Array.from({ length: count }, (_, i) =>
      weightRow(`T${i + 1}`, i === 0 ? 50 : 40 - i, 'buy'),
    ).concat([{ ticker: 'OLD', action: 'buy', target_weight_pct: 1, sector_label: 'Tech', weight_change_pct: 0 }]);
  // 25 books exist; only the last 20 (by key day) should be read/drawn.
  const extra = Array.from({ length: 5 }, (_, i) => `2026-11-${String(10 + i).padStart(2, '0')}`);
  const files: Record<string, string> = {};
  for (const day of [...extra, ...days]) files[bookKey(day)] = book(day, rows(day, 12));
  // Make the latest book name the "current" top 10: T1 largest, then T2..T10. T11/T12/OLD are smaller.
  files[bookKey(days.at(-1)!)] = book(days.at(-1)!, [
    ...Array.from({ length: 12 }, (_, i) => weightRow(`T${i + 1}`, 30 - i, 'buy')),
    weightRow('OLD', 0.5, 'buy'),
  ]);

  const html = await render(files);
  assert.match(html, /Target weight by day/);
  // Drawn as a chart (enough days).
  assert.match(html, /<svg[^>]*aria-label="Target weight by day"/);
  // Current 10 largest from latest book are T1..T10 shown in the chart legend.
  const chart = html.match(/<figure><figcaption>Target weight by day<\/figcaption>[\s\S]*?<\/figure>/)?.[0] ?? '';
  assert.notEqual(chart, '');
  for (let i = 1; i <= 10; i++) assert.match(chart, new RegExp(`>${`T${i}`} `));
  assert.doesNotMatch(chart, />T11 /);
  assert.doesNotMatch(chart, />T12 /);
  assert.doesNotMatch(chart, />OLD /);
  // Oldest 5 (outside last 20) are not on the axis.
  assert.doesNotMatch(chart, /2026-11-10/);
  // First of the last 20 is on the axis.
  assert.match(chart, /2026-12-01/);
});

test('a day whose order book cannot be read is a gap, not zero, on the target-weight chart', async () => {
  const days = Array.from({ length: 8 }, (_, i) => `2026-12-${String(10 + i).padStart(2, '0')}`);
  const files: Record<string, string> = {};
  for (const day of days) files[bookKey(day)] = book(day, [weightRow('AAA', 10), weightRow('BBB', 20)]);
  const unread = '2026-12-14';
  files[bookKey(unread)] = '{not json';

  const html = await render(files);
  assert.match(html, /Target weight by day/);
  // The unread day's label is not plotted as an axis point (no other series has it) and no zero is fabricated.
  assert.doesNotMatch(html, />2026-12-14</);
  assert.doesNotMatch(html, /2026-12-14 0%/);
  // Readable days still render.
  assert.match(html, /2026-12-10/);
  assert.match(html, /2026-12-17/);
  // The series values are present (non-zero weights).
  assert.match(html, /AAA 10%/);
  assert.match(html, /BBB 20%/);
});

test('reading target-weight history uses one list and at most 20 book reads', async () => {
  const days = Array.from({ length: 25 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const files: Record<string, string> = {};
  for (const day of days) files[bookKey(day)] = book(day, [weightRow('AAA', 10)]);
  let bookLists = 0;
  let bookGets = 0;
  const s3: S3 = {
    list: async (prefix) => {
      if (prefix === KEYS.books) bookLists += 1;
      return Object.keys(files)
        .filter((one) => one.startsWith(prefix))
        .map((one) => ({ key: one, modified: now }));
    },
    folders: async () => [],
    get: async (one) => {
      if (one.startsWith(KEYS.books)) bookGets += 1;
      const found = files[one];
      if (found === undefined) throw new Error('missing');
      return found;
    },
  };
  const found = await read(s3, s3);
  // Cap is named in code.
  assert.equal(WEIGHT_CHART_BOOKS, 20);
  assert.equal(WEIGHT_CHART_TARGETS, 10);
  // One list call for the books prefix, at most 20 reads.
  assert.equal(bookLists, 1);
  assert.equal(bookGets, 20);
  assert.equal(found.books.length, 20);
  assert.equal(found.bookDays[0], '2026-12-06');
  assert.equal(found.bookDays.at(-1), '2026-12-25');
});

test('an unreadable latest book leaves the weight chart without current targets', async () => {
  const days = Array.from({ length: 8 }, (_, i) => `2026-12-${String(10 + i).padStart(2, '0')}`);
  const files: Record<string, string> = {};
  for (const day of days) files[bookKey(day)] = book(day, [weightRow('AAA', 10)]);
  // Latest is unreadable: no "current" target list, so chart shows no points.
  const s3 = store(files, [bookKey(days.at(-1)!)]);
  const html = page(await read(s3, s3), '', now);
  assert.match(html, /Target weight by day/);
  assert.match(html, /No points yet\./);
});
