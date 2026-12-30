import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEYS, page, read } from '../src/crucible.ts';
import type { S3 } from '../src/s3.ts';
import { text as plain } from '../src/text.ts';

const now = new Date('2026-12-24T18:00:00Z');
const key = (day: string) => `${KEYS.orders}${day}.json`;
const statementKey = (day: string) => `${KEYS.statements}${day}.json`;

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

test('the newest broker statement reports holdings under the key date and its cash', async () => {
  const html = await render({
    [statementKey('2026-12-22')]: JSON.stringify({
      trading_day: '2026-12-22',
      positions: [{ trading_day: '2026-12-22', symbol: 'OLDER', shares: 1 }],
    }),
    [statementKey('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-23',
      cash: 2000,
      positions: [{ trading_day: '2026-12-23', symbol: 'NEWEST', shares: 42 }],
    }),
  });
  assert.match(html, /<h3>What the broker reports holding for 2026-12-23<\/h3>/);
  assert.match(html, /<td[^>]*>2026-12-23<\/td><td>NEWEST<\/td><td>42<\/td>/);
  assert.doesNotMatch(html, /OLDER/);
  assert.match(html, /Cash: \$2,000/);
});

test('a holding row with a missing symbol or mismatched date shows what is missing as unknown', async () => {
  const html = await render({
    [statementKey('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-23',
      positions: [
        { symbol: 'MISSING', shares: 1 },
        { trading_day: '2026-12-22', symbol: 'DIFFERS', shares: 2 },
        { trading_day: '2026-12-23', shares: 3 },
        { date: '2026-12-23', symbol: 'DATED', shares: 4 },
      ],
    }),
  });
  assert.match(html, /<td[^>]*>unknown<\/td><td>MISSING<\/td><td>1<\/td>/);
  assert.match(html, /<td[^>]*>unknown<\/td><td>DIFFERS<\/td><td>2<\/td>/);
  assert.match(html, /<td[^>]*>2026-12-23<\/td><td>unknown<\/td><td>3<\/td>/);
  assert.match(html, /<td[^>]*>2026-12-23<\/td><td>DATED<\/td><td>4<\/td>/);
  assert.match(html, /<h3>What the broker reports holding for 2026-12-23<\/h3>/);
});

test('a statement whose trading_day is missing or differs shows dated rows as unknown', async () => {
  const missing = await render({
    [statementKey('2026-12-23')]: JSON.stringify({
      positions: [{ trading_day: '2026-12-23', symbol: 'NO_STATEMENT_DAY', shares: 1 }],
    }),
  });
  assert.match(missing, /<h3>What the broker reports holding for 2026-12-23<\/h3>/);
  assert.match(missing, /<td[^>]*>unknown<\/td><td>NO_STATEMENT_DAY<\/td><td>1<\/td>/);
  assert.doesNotMatch(missing, /<td[^>]*>2026-12-23<\/td><td>NO_STATEMENT_DAY<\/td>/);
  const differs = await render({
    [statementKey('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-22',
      positions: [{ trading_day: '2026-12-23', symbol: 'WRONG_STATEMENT_DAY', shares: 2 }],
    }),
  });
  assert.match(differs, /<td[^>]*>unknown<\/td><td>WRONG_STATEMENT_DAY<\/td><td>2<\/td>/);
  assert.doesNotMatch(differs, /<td[^>]*>2026-12-23<\/td><td>WRONG_STATEMENT_DAY<\/td>/);
});

test('an empty positions list with a missing or different statement date does not claim no positions for the key date', async () => {
  const missing = await render({
    [statementKey('2026-12-23')]: JSON.stringify({ positions: [] }),
  });
  assert.doesNotMatch(missing, /no positions held for 2026-12-23/);
  assert.match(missing, /statement date is unknown/);
  const differs = await render({
    [statementKey('2026-12-23')]: JSON.stringify({ trading_day: '2026-12-22', positions: [] }),
  });
  assert.doesNotMatch(differs, /no positions held for 2026-12-23/);
  assert.match(differs, /statement date is unknown/);
});

test('a missing or unreadable broker statement says the holdings table is not known', async () => {
  const missing = await render({});
  assert.match(missing, /Not known: the broker statement is missing or could not be read\./);
  assert.match(missing, /The broker statement could not be read\./);
  assert.match(missing, /Cash: not known/);
  const unread = await render({ [statementKey('2026-12-23')]: JSON.stringify({ positions: [] }) }, [
    statementKey('2026-12-23'),
  ]);
  assert.match(unread, /Not known: the broker statement is missing or could not be read\./);
  assert.doesNotMatch(unread, /no positions held/);
  const denied: S3 = {
    list: async () => {
      throw new Error('denied');
    },
    get: async () => '',
  };
  const blocked = page(await read(undefined, denied), '', now);
  assert.match(blocked, /Not known: the broker statement is missing or could not be read\./);
  assert.match(blocked, /The broker statement could not be read\./);
});

test('a newest broker statement older than 4 calendar days is marked out of date with the reason', async () => {
  const stale = await render({
    [statementKey('2026-12-19')]: JSON.stringify({ trading_day: '2026-12-19', positions: [] }),
  });
  assert.match(stale, /The broker holdings table is out of date: its newest statement is for 2026-12-19/);
  assert.match(stale, /more than 4 calendar days ago/);
  const current = await render({
    [statementKey('2026-12-20')]: JSON.stringify({ trading_day: '2026-12-20', positions: [] }),
  });
  assert.doesNotMatch(current, /The broker holdings table is out of date/);
});

test('an invalid broker statement key is skipped and counted, and a script in a symbol is escaped', async () => {
  const html = await render({
    [statementKey('2026-02-30')]: JSON.stringify({ positions: [{ symbol: 'INVALID', shares: 1 }] }),
    [statementKey('2026-12-23')]: JSON.stringify({
      trading_day: '2026-12-23',
      positions: [{ trading_day: '2026-12-23', symbol: '<script>alert(1)</script>', shares: 5 }],
    }),
  });
  assert.match(html, /<h3>What the broker reports holding for 2026-12-23<\/h3>/);
  assert.match(html, /Skipped 1 key that is not a real calendar date\./);
  assert.doesNotMatch(html, /INVALID/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.doesNotMatch(html, /href="[^"]*s3/);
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
