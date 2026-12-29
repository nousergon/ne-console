import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { page, SHARE } from '../src/shipru.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const record = (rows: Record<string, unknown>[]) => ({ generated_utc: at, cadence_minutes: 30, rows });

test('compared models are ordered by solved then fewest minutes, with dollars and on a plan', () => {
  const html = page(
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
    {},
    '',
    '',
    now,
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
  const html = page(record([{ table: 'issue', item: 'a#1', stage: 'landed', ended: at }]), {}, '', '', now);
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>No comparison yet\.<\/p>/s);
});

test('a record that cannot be used reads Not known in the comparison section', () => {
  const html = page({}, {}, '', '', now);
  assert.match(html, /<h2>Which model solves most<\/h2>.*<p>Not known: see the reason above\.<\/p>/s);
});

const first = { day: '2026-12-28', merged: 75, author: 30 };
const shareHeading = '<h2>Share of merged changes, day by day</h2>';

test('UTC midnight does not change the Pacific tile or the ledger order', () => {
  const generated_utc = '2026-12-29T00:05:00Z';
  const html = page(
    {},
    { generated_utc, rows: [first, { day: '2026-12-26', merged: 3, author: 2 }] },
    '<p>Work board</p>',
    '',
    new Date(generated_utc),
  );
  assert.match(html, /<b>40%<\/b><span>Share of merged changes today<\/span><small>30 of 75<\/small>/);
  assert.ok(html.includes(`<h2>Work in flight</h2><p>Work board</p>${shareHeading}`));
  assert.match(html, /Without the changes that only follow a release, and without the plan&#39;s own repository\./);
  assert.match(html, /<th>Day<\/th><th>By Shipru<\/th><th>All<\/th><th>Share<\/th>/);
  assert.match(
    html,
    /<td>2026-12-28<\/td><td>30<\/td><td>75<\/td><td>40%<\/td>.*<td>2026-12-26<\/td><td>2<\/td><td>3<\/td><td>67%<\/td>/,
  );
});

test('a later row cannot stand in for today, and zero merges are not zero percent', () => {
  const zero = { ...first, merged: 0, author: 0 };
  const yesterday = { ...first, day: '2026-12-27' };
  const share = (rows: Record<string, unknown>[]) => page({}, { generated_utc: at, rows }, '', '', now);
  assert.match(
    share([yesterday, zero]),
    /<b>Not known: no row for today yet<\/b><span>Share of merged changes today<\/span>/,
  );
  const html = share([zero, yesterday]);
  assert.match(html, /<b>nothing merged<\/b><span>Share of merged changes today<\/span>/);
  assert.match(html, /<td>2026-12-28<\/td><td>0<\/td><td>0<\/td><td>nothing merged<\/td>/);
});

test('missing, old, future-dated and malformed share records do not show partial figures or hide other sections', () => {
  const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();
  const badRows = [
    [null, 'day in YYYY-MM-DD form'],
    [{ ...first, day: '<bad day>' }, 'day in YYYY-MM-DD form'],
    [{ ...first, day: '2026-02-30' }, 'day in YYYY-MM-DD form'],
    [{ ...first, day: '2026-13-01' }, 'day in YYYY-MM-DD form'],
    [{ ...first, merged: '75' }, 'count of all merges'],
    [{ ...first, merged: 4.5 }, 'count of all merges'],
    [{ ...first, author: -1 }, 'Shipru count'],
    [{ ...first, author: 76 }, 'Shipru count'],
  ] as const;
  const cases = [
    [{}, 'could not be read'],
    [{ generated_utc: old, valid_until: now.toISOString(), rows: [first] }, 'out of date'],
    [{ generated_utc: new Date(now.getTime() + 1).toISOString(), rows: [first] }, 'future'],
    [{ generated_utc: at }, 'lacks rows'],
    ...badRows.map(([row, reason]) => [{ generated_utc: at, rows: [first, row] }, reason] as const),
  ] as const;
  for (const [share, reason] of cases) {
    const html = page(record([]), share, '<p>Work board</p>', '<p>Components</p>', now);
    assert.match(html, /<b>Not known<\/b><span>Share of merged changes today<\/span>/);
    const section = html.slice(html.indexOf(shareHeading), html.indexOf('<h2>Models</h2>'));
    assert.match(section, /<p>Not known:/);
    assert.ok(section.includes(reason), reason);
    assert.doesNotMatch(section, /<table>|bad day|40%/);
    assert.match(
      html,
      /Nothing stopped in the last 24 hours\..*Work board.*No model ran today\..*No comparison yet\..*Components/s,
    );
  }
});

test('the Shipru route reads the share record independently and preserves the read log field', async (t) => {
  const generated_utc = new Date().toISOString();
  const events: unknown[] = [];
  const server = serve((event, fields) => events.push({ event, ...fields }), '', {
    sources: {},
    s3: {
      list: async () => [],
      get: async (key) => {
        if (key !== SHARE) throw new Error('NoSuchKey');
        return JSON.stringify({ generated_utc, rows: [first] });
      },
    },
  });
  const request = new IncomingMessage(new Socket());
  request.url = '/own/shipru';
  const response = new ServerResponse(request);
  const body = await new Promise<string>((done) => {
    t.mock.method(response, 'end', (body: string) => {
      done(body);
      return response;
    });
    server.emit('request', request, response);
  });
  assert.equal(response.statusCode, 200);
  assert.match(body, /<td>2026-12-28<\/td><td>30<\/td><td>75<\/td><td>40%<\/td>/);
  assert.deepEqual(events, [{ event: 'shipru', read: false, share: true }]);
});
