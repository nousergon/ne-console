import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TONE } from '../src/blocks.ts';
import { BOARD, page as data, GRID_DAYS, HISTORY, RUNS, read } from '../src/data.ts';
import { page as platform } from '../src/platform.ts';
import { stale, verdictOf } from '../src/record.ts';

const now = new Date('2026-12-24T18:00:00Z');
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

test('a writer that stops leaves an out-of-date record, never its last ok', () => {
  const lastOk = { status: 'ok', ran_at: hoursAgo(7), cadence_minutes: 180 };
  assert.equal(verdictOf(lastOk, now), 'unknown');
  assert.equal(verdictOf({ ...lastOk, ran_at: hoursAgo(1) }, now), 'ok');
  assert.equal(verdictOf({ status: 'ok', valid_until: hoursAgo(1), ran_at: hoursAgo(2) }, now), 'unknown');
  assert.match(stale({ status: 'ok' }, now, 3_600_000, 'record') ?? '', /does not say when/);
  assert.match(stale({}, now, 3_600_000, 'record') ?? '', /could not be read/);
});

test('an old alert-delivery ok does not tell the platform page that alerts work', () => {
  const html = platform(
    {
      units: [{ unit: 'a.service', kind: 'service', active_state: 'active' }],
      unitsAt: hoursAgo(0.1),
      faults: { rows: {}, check: {} },
      checks: [{ id: 'alert-delivery', found: { status: 'ok', ran_at: hoursAgo(9), cadence_minutes: 180 } }],
    },
    '',
    now,
  );
  assert.doesNotMatch(html, /a test alert reached the log/);
  assert.match(html, /out of date/);
});

const feed = { clause: 'feed.run_record', unit_id: 'a', state: 'MET' };
const board = (units: object[] = [feed]) =>
  JSON.stringify({
    generated_utc: hoursAgo(1),
    trading_day: '2026-12-24',
    clauses_met: 8,
    clauses_total: 10,
    connection_counts: { connected: 2, units_total: 2 },
    units,
  });

test('one failed listing turns only that feed amber and leaves other runs green', async () => {
  const found = await read({
    get: async () => board([feed, { ...feed, unit_id: 'b' }]),
    list: async () => [],
    folders: async (prefix) => {
      if (prefix === `${RUNS}a/`) throw new Error('unread');
      return [`${prefix}2026-12-24/`];
    },
  });
  const html = data(found, '', now);
  assert.equal(
    html.match(new RegExp(`background:${TONE.unknown}" title="a [^"]+: not known"`, 'g'))?.length,
    GRID_DAYS,
  );
  assert.match(html, /class="cell ran" title="b 2026-12-24"/);
  assert.match(html, /The run days of 1 of 2 feeds could not be read\./);
});

test('empty listings leave grey squares without a read problem', async () => {
  const found = await read({ get: async () => board(), list: async () => [], folders: async () => [] });
  const html = data(found, '', now);
  assert.equal(html.match(/class="cell" title="a /g)?.length, GRID_DAYS);
  assert.doesNotMatch(html, /class="problem"/);
});

test('a store without folder listings still shows a missed run and flags a failed history listing', async () => {
  const found = await read({
    get: async () => board([{ ...feed, state: 'MISSED', detail: 'run due at 2026-12-23' }]),
    list: async () => {
      throw new Error('unread');
    },
  });
  const html = data(found, '', now);
  assert.match(html, /class="cell missed" title="a 2026-12-23: due, no run recorded"/);
  assert.equal(html.match(/: not known"/g)?.length, GRID_DAYS - 1);
  assert.match(html, /The daily history could not be listed\./);
});

test('an unreadable history day is reported and an older eighth row cannot stand in for last week', async () => {
  const history = async (missing: number) => {
    const found = await read({
      folders: async () => [],
      list: async () =>
        Array.from({ length: 9 }, (_, i) => ({ key: `${HISTORY}2026-12-${15 + i}/history_row.json`, modified: now })),
      get: async (key) => {
        if (key === BOARD) return board();
        const day = Number(key.slice(HISTORY.length + 8, HISTORY.length + 10));
        if (day === missing) throw new Error('unread');
        return JSON.stringify({ columns: { 'board met': `${day - 15}/10` } });
      },
    });
    return data(found, '', now);
  };
  const html = await history(20);
  assert.match(html, /1 day of daily history could not be read\./);
  assert.match(html, /\+7 in a week/);
  assert.match(await history(16), /no week-ago reading/);
});
