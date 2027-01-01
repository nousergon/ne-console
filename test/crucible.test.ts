import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS, lastDay, page, problemsAt, read } from '../src/crucible.ts';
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

test('the latest trading day shows only the newest orders and distinguishes their day from the session', async () => {
  const record = (symbol: string, day: string) =>
    JSON.stringify({
      trading_day: day,
      calendar_date: '2026-12-31',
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
  const s3 = store({
    [key('2026-12-29')]: record('OLDER', '2026-12-29'),
    [key('2026-12-30')]: record('NEWEST', '2026-12-30'),
  });
  const html = page(await read(s3, s3), '', new Date('2027-01-01T12:00:00Z'));
  assert.match(html, /<h2>The latest trading day<\/h2>/);
  assert.match(html, /Trading day 2026-12-31: 1 of 1 orders filled/);
  assert.ok(html.includes('<h3>Orders sent for 2026-12-30 (the session record is for 2026-12-31)</h3>'));
  assert.match(
    html,
    /<td[^>]*>2026-12-30<\/td><td>NEWEST<\/td><td>buy<\/td><td>10<\/td><td>100\.00<\/td><td>100\.50<\/td>/,
  );
  assert.doesNotMatch(html, /OLDER/);
  assert.match(plain(html), /## The latest trading day[\s\S]*Orders sent for 2026-12-30/);
});

test('an impossible session date is never quoted in the orders heading', async () => {
  const s3 = store({
    [key('2026-02-27')]: JSON.stringify({
      calendar_date: '2026-02-30',
      orders: [{ trading_day: '2026-02-27', symbol: 'FIRST' }],
    }),
  });
  const html = page(await read(s3, s3), '', new Date('2026-03-03T12:00:00Z'));
  assert.match(html, /<h3>Orders sent for 2026-02-27<\/h3>/);
});

test('a missing or impossible order day stays amber even for a complete fill', async () => {
  const html = await render({
    [key('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-22',
      orders: [
        { symbol: 'MISSING', quantity: 1, filled_quantity: 1 },
        { trading_day: '2026-02-30', symbol: 'INVALID', quantity: 2 },
      ],
    }),
  });
  assert.match(html, /<h3>Orders sent for 2026-12-22<\/h3>/);
  assert.match(html, /<td style="background:#fde9c8">not known<\/td><td>MISSING<\/td>/);
  assert.match(plain(html), /\| not known \[AMBER, not known\] \| INVALID \|/);
});

test('orders from different trading days appear under their own headings', async () => {
  const html = await render({
    [key('2026-12-23')]: JSON.stringify({
      calendar_date: '2026-12-23',
      orders: [
        { trading_day: '2026-12-22', symbol: 'FIRST' },
        { trading_day: '2026-12-23', symbol: 'SECOND' },
      ],
    }),
  });
  assert.match(
    html,
    /<h3>Orders sent for 2026-12-22 .*?<\/h3><table>.*?<tbody><tr><td[^>]*>2026-12-22<\/td><td>FIRST<\/td>/,
  );
  assert.match(
    html,
    /<h3>Orders sent for 2026-12-23<\/h3><table>.*?<tbody><tr><td[^>]*>2026-12-23<\/td><td>SECOND<\/td>/,
  );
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

const statementKey = (day: string) => `${KEYS.statements}${day}.json`;
const statement = { trading_day: '2026-12-23', positions: { BBB: 7, AAA: 40 }, cash_usd: 2000 };
const withStatements = async (files: Record<string, string>, failed: string[] = []) => {
  const day = statement.trading_day;
  const s3 = store(
    {
      [KEYS.perf]: JSON.stringify({ generated_at: now }),
      [key(day)]: JSON.stringify({ calendar_date: day, summary: { n_orders: 0, n_filled: 0 } }),
      [`${KEYS.books}${day}.json`]: JSON.stringify({ session_date: day }),
      [`${KEYS.reconciliations}${day}.json`]: JSON.stringify({ trading_day: day, clean: true }),
      ...files,
    },
    failed,
  );
  return read(s3, s3);
};

test('broker holdings are sorted by symbol and show only the reported cash, never the account', async () => {
  const found = await withStatements({
    [statementKey(statement.trading_day)]: JSON.stringify({ ...statement, account: 'HIDDEN', accrued_cash_usd: 5 }),
  });
  assert.deepEqual(problemsAt(found, now), []);
  assert.equal(lastDay(found, now).tone, 'good');
  const html = page(found, '', now);
  assert.match(html, /Orders sent for .*What the broker reports holding for 2026-12-23.*Did our books match/);
  assert.match(html, /<th>Symbol<\/th><th>Shares<\/th>.*<td>AAA<\/td><td>40<\/td>.*<td>BBB<\/td><td>7<\/td>/);
  assert.match(html, /Cash: \$2,000/);
  assert.doesNotMatch(html, /HIDDEN/);
});

test('a partial broker statement hides both holdings and cash and flags only the first problem', async () => {
  const day = statement.trading_day;
  for (const [record, reason] of [
    [{}, 'names another day'],
    [{ ...statement, trading_day: '2026-12-22' }, 'names another day'],
    [{ ...statement, positions: [] }, 'has no usable positions'],
    [{ ...statement, positions: { AAA: 40, BBB: '7' } }, 'has no usable positions'],
    [{ ...statement, cash_usd: undefined, accrued_cash_usd: 5 }, 'has no cash'],
  ] as const) {
    const found = await withStatements({ [statementKey(day)]: JSON.stringify(record) });
    const problem = `The broker statement for ${day} ${reason}.`;
    assert.deepEqual(problemsAt(found, now), [problem]);
    assert.equal(lastDay(found, now).tone, 'unknown');
    const html = page(found, '', now);
    assert.ok(html.includes(`Not known: ${problem}`));
    assert.match(html, /Cash: not known/);
    assert.doesNotMatch(html, /AAA|BBB|The broker reports no holdings/);
  }
});

test('an unreadable newest broker statement never falls back to older holdings', async () => {
  const newest = statementKey('2026-12-24');
  const found = await withStatements(
    {
      [statementKey(statement.trading_day)]: JSON.stringify(statement),
      [newest]: '{}',
    },
    [newest],
  );
  const unread = ['The broker statement could not be read.'];
  assert.deepEqual(problemsAt(found, now), unread);
  assert.deepEqual(problemsAt(await withStatements({}), now), unread);
  assert.doesNotMatch(page(found, '', now), /AAA|BBB/);
  assert.doesNotMatch(problemsAt(await read(undefined, undefined), now).join(' '), /broker statement/);
});

test('a broker statement older than four calendar days keeps its holdings under a warning', async () => {
  const day = '2026-12-19';
  const found = await withStatements({ [statementKey(day)]: JSON.stringify({ ...statement, trading_day: day }) });
  assert.deepEqual(problemsAt(found, new Date('2026-12-23T23:59:59Z')), []);
  assert.deepEqual(problemsAt(found, now), ['The newest broker statement is from 2026-12-19.']);
  assert.match(
    page(found, '', now),
    /holding for 2026-12-19.*The newest broker statement is from 2026-12-19.*AAA.*BBB.*Cash: \$2,000/,
  );
});

test('broker symbols are escaped and impossible statement dates are counted and skipped', async () => {
  const html = await render({
    [statementKey('2026-02-30')]: '{}',
    [statementKey(statement.trading_day)]: JSON.stringify({ ...statement, positions: { '<script>': 7 } }),
  });
  assert.match(html, /Skipped 1 key.*&#60;script&#62;/);
  assert.doesNotMatch(html, /<script>/);
});

test('a broker statement with no holdings still shows its cash', async () => {
  const html = await render({ [statementKey(statement.trading_day)]: JSON.stringify({ ...statement, positions: {} }) });
  assert.match(html, /The broker reports no holdings\..*Cash: \$2,000/);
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
  assert.match(current, /<b>2026-12-24<\/b><span>Weekly run<\/span><small>not verified: Missing prices<\/small>/);
  assert.match(plain(current), /Weekly run: 2026-12-24 \(not verified: Missing prices\) \[AMBER, not known\]/);
  assert.match(plain(view('2027-01-03T11:59:59Z')), /Weekly run: .*\[AMBER, not known\]/);
  assert.match(plain(view('2027-01-03T12:00:00Z')), /Weekly run: .*\[RED\]/);
  assert.match(plain(view('2027-01-04T12:00:00Z')), /Weekly run: 2026-12-24 .*\[RED\]/);
});

test('an unverified weekly run flags the headline and explains the worst row without losing unknown codes', async () => {
  const view = async (code: string) =>
    plain(
      await weeklyView({
        [report('2026-12-24')]: JSON.stringify({
          generated_utc: now,
          grade: 'UNVERIFIED',
          grade_reason: `worst row: portfolio_excess_return_s_ratio (${code})`,
        }),
      }),
    );
  const missing = await view('N/A-MISSING-INPUT');
  assert.match(missing, /Not known: .*weekly run/);
  assert.match(
    missing,
    /Weekly run: 2026-12-24 \(not verified: an input was missing \(portfolio excess return ratio\)\) \[AMBER, not known\]/,
  );
  assert.match(await view('N/A-NEW'), /not verified: N\/A-NEW \(portfolio excess return ratio\)/);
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
