import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { page, SHARE, shareDays } from '../src/shipru.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const record = (rows: Record<string, unknown>[]) => ({ generated_utc: at, cadence_minutes: 30, rows });
const metricsOnly = (found: Record<string, unknown>) => page(found, '', '', now, shareDays({}, now));

test('compared models are ordered by solved then fewest minutes, with dollars and on a plan', () => {
  const html = metricsOnly(
    record([
      {
        table: 'compare',
        key: 'codex',
        agent: 'codex',
        model: 'codex default',
        solved: 9,
        of: 14,
        minutes: 40,
        usd: 0,
        unknown_cost: 9,
      },
      {
        table: 'compare',
        key: 'alpha',
        agent: 'alpha',
        model: 'alpha',
        solved: 9,
        of: 14,
        minutes: 30,
        usd: 12,
        unknown_cost: 0,
      },
      {
        table: 'compare',
        key: 'beta',
        agent: 'beta',
        model: 'beta',
        solved: 4,
        of: 14,
        minutes: 10,
        usd: 3,
        unknown_cost: 0,
      },
    ]),
  );
  const section = html.slice(html.indexOf('<h2>Which model solves most</h2>'));
  assert.match(
    section,
    /Every night each model tries issues that were solved before\. A task counts as solved when the tests of the real change pass\./,
  );
  assert.match(section, /9 of 14/);
  assert.match(section, /\$12/);
  assert.match(section, /on a plan/);
  const place = (model: string) => section.indexOf(`<td>${model}</td>`);
  assert.ok(place('alpha') < place('codex default') && place('codex default') < place('beta'));
});

test('a record without comparison rows reads No comparison yet.', () => {
  const html = metricsOnly(record([{ table: 'issue', item: 'a#1', stage: 'landed', ended: at }]));
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>No comparison yet\.<\/p>/s);
});

test('a record that cannot be used reads Not known in the comparison section', () => {
  const html = metricsOnly({});
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
});

const midnight = new Date('2026-12-29T00:05:00Z');
const shares = {
  generated_utc: midnight.toISOString(),
  rows: [
    { day: '2026-12-28', merged: 75, author: 30 },
    { day: '2026-12-24', merged: 200, author: 29 },
  ],
};
const withShare = (found: Record<string, unknown>, readAt = midnight) =>
  page(
    { ...record([]), generated_utc: readAt.toISOString() },
    '<p>work rows</p>',
    '',
    readAt,
    shareDays(found, readAt),
  );

test('a UTC midnight run still shows today in Pacific time and keeps the ledger’s listed days', () => {
  const html = withShare(shares);
  assert.match(html, /<b>40%<\/b><span>Share of merged changes today<\/span><small>30 of 75<\/small>/);
  assert.match(html, /<h2>Work in flight<\/h2><p>work rows<\/p><h2>Share of merged changes, day by day<\/h2>/);
  assert.match(html, /Without the changes that only follow a release, and without the plan&#39;s own repository\./);
  assert.match(html, /<th>Day<\/th><th>By Shipru<\/th><th>All<\/th><th>Share<\/th>/);
  assert.match(
    html,
    /<td>2026-12-28<\/td><td>30<\/td><td>75<\/td><td>40%<\/td>.*<td>2026-12-24<\/td><td>29<\/td><td>200<\/td><td>15%<\/td>/,
  );
});

test('after Pacific midnight a fresh record can show history without claiming today’s share', () => {
  const justAfter = new Date('2026-12-29T08:05:00Z');
  const html = withShare({ ...shares, generated_utc: '2026-12-29T07:55:00Z' }, justAfter);
  assert.match(html, /<b>Not known: no row for today yet<\/b><span>Share of merged changes today<\/span>/);
  assert.match(html, /<td>2026-12-28<\/td><td>30<\/td><td>75<\/td><td>40%<\/td>/);
});

test('a day without merges reads nothing merged rather than a percent', () => {
  const html = withShare({ ...shares, rows: [{ day: '2026-12-28', merged: 0, author: 0 }] });
  assert.match(html, /<b>nothing merged<\/b><span>Share of merged changes today<\/span>/);
  assert.match(html, /<td>2026-12-28<\/td><td>0<\/td><td>0<\/td><td>nothing merged<\/td>/);
});

test('missing, stale or malformed share data hides both share displays without hiding other sections', () => {
  const cases = [
    [{}, 'could not be read'],
    [{ ...shares, generated_utc: '2026-12-28T20:05:00Z', valid_until: midnight.toISOString() }, 'out of date'],
    [{ ...shares, generated_utc: '2026-12-28' }, 'invalid generation time'],
    [{ ...shares, rows: [...shares.rows, { day: '<bad day>', merged: 1, author: 1 }] }, 'YYYY-MM-DD'],
    [{ ...shares, rows: [...shares.rows, { day: '2026-12-23', merged: 1, author: '1' }] }, 'nonnegative whole number'],
    [{ ...shares, rows: [...shares.rows, { day: '2026-12-23', merged: 1, author: 2 }] }, 'more by Shipru'],
  ] as const;
  for (const [found, reason] of cases) {
    const html = withShare(found);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
    assert.match(html, new RegExp(`<h2>Share of merged changes, day by day</h2>.*?<p>Not known: [^<]*${reason}`));
    assert.doesNotMatch(html, /40%|bad day/);
    assert.match(html, /<h2>Work in flight<\/h2><p>work rows<\/p>/);
    assert.match(html, /<h2>Models<\/h2><p>No model ran today\.<\/p>/);
  }
});

test('a missing or empty share record is not logged as measured and does not change the metrics read result', async () => {
  const events: unknown[] = [];
  const requested: string[] = [];
  const empty = JSON.stringify({ generated_utc: new Date().toISOString(), rows: [] });
  for (const share of [undefined, empty]) {
    const server = serve((event, fields) => events.push({ event, ...fields }), '', {
      sources: { shipru: 'metrics.json' },
      s3: {
        list: async () => [],
        get: async (key) => {
          requested.push(key);
          if (key === 'metrics.json') return empty;
          if (key === SHARE && share !== undefined) return share;
          throw new Error('S3 answered 404');
        },
      },
    });
    let status = 0;
    const html = await new Promise<string>((done) => {
      server.emit(
        'request',
        { url: '/own/shipru' },
        {
          writeHead(code: number) {
            status = code;
            return this;
          },
          end: done,
        },
      );
    });
    assert.equal(status, 200);
    assert.match(html, /<b>Not known(?:: no row for today yet)?<\/b><span>Share of merged changes today<\/span>/);
    assert.doesNotMatch(html, /S3 answered 404/);
    assert.ok(requested.splice(0).includes(SHARE));
    assert.deepEqual(events.splice(0), [{ event: 'shipru', read: true, share: false }]);
  }
});
