import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { GEN_LEADS, gather, LEDGER_ROWS, limits, MIN_SAMPLES, PRAXIS_RUNS, page } from '../src/work.ts';

const now = new Date('2026-12-26T20:00:00Z');
const at = '2026-12-26T19:55:00Z';

test('a Gen run whose issue the ledger has closed shows as landed, since Gen never writes landed', () => {
  const { work } = gather(
    {
      gen: {
        generated_utc: at,
        rows: [
          { table: 'lead_run', fire: 'f1', item: 'nousergon/krepis#7', step: 'review', since: '2026-12-26T18:00:00Z' },
        ],
      },
      ledger: {
        generated_utc: at,
        rows: [{ table: 'item', item: 'krepis#7', state: 'done', moved_at: '2026-12-26T19:00:00Z', track: 't' }],
      },
      shipru: {},
      praxis: {},
    },
    now,
  );
  assert.deepEqual(
    work.map((one) => [one.who, one.key, one.step]),
    [['Gen', 'krepis#7', 'landed']],
  );
});

test('time colours stay off until a step has enough measured times, so a guess never turns a card red', () => {
  const few = Array.from({ length: MIN_SAMPLES - 1 }, () => 10);
  assert.deepEqual(limits({ working: few, review: [] }), {});
  assert.deepEqual(limits({ working: [...few, 10], review: [] }).working, { amber: 10, red: 20, n: MIN_SAMPLES });
});

test('a Praxis run that ends in an outcome the page does not map stays on the board as stopped, never dropped', () => {
  const { work } = gather(
    {
      praxis: {
        generated_utc: at,
        rows: [
          {
            table: 'run',
            item: 'tracker#5',
            outcome: 'lease_lost',
            started_at: '2026-12-26T18:00:00Z',
            ended_at: '2026-12-26T18:30:00Z',
          },
          {
            table: 'run',
            item: 'tracker#6',
            outcome: 'something_new',
            started_at: '2026-12-26T18:00:00Z',
            ended_at: '2026-12-26T18:30:00Z',
          },
        ],
      },
      gen: {},
      shipru: {},
      ledger: {},
    },
    now,
  );
  assert.deepEqual(
    work.map((one) => [one.key, one.step]),
    [
      ['tracker#5', 'stopped'],
      ['tracker#6', 'stopped'],
    ],
  );
});

test("runners' work outside every track comes first, so the board never looks as if only plan items are worked on", () => {
  const html = page(
    {
      ledger: {
        generated_utc: at,
        rows: [
          { table: 'track', track: 'plans#2', title: 'Second', rank: 2 },
          { table: 'track', track: 'plans#1', title: 'First', rank: 1 },
          { table: 'item', item: 'a#1', state: 'in progress', moved_at: at, track: 'plans#2' },
          { table: 'item', item: 'a#2', state: 'in progress', moved_at: at, track: 'plans#1' },
          { table: 'item', item: 'tracker#6', state: 'done', moved_at: at, track: '' },
        ],
      },
      shipru: {
        generated_utc: at,
        rows: [
          { table: 'issue', item: 'o/tracker#5:o/b', stage: 'drafting', taken: at },
          // Closed by the ledger after Shipru last moved it, outside every track: still in the same first row.
          {
            table: 'issue',
            item: 'o/tracker#6:o/b',
            stage: 'drafting',
            taken: '2026-12-26T18:00:00Z',
            stage_minutes: 100,
          },
        ],
      },
      praxis: {},
      gen: {
        generated_utc: at,
        rows: [{ table: 'lead_run', fire: 'f1', step: 'working', since: at }],
      },
    },
    now,
  );
  const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td>/g)].map((found) => found[1]);
  assert.deepEqual(rows, ['Not in a track', 'First', 'Second']);
  const first = html.slice(html.indexOf('Not in a track'), html.indexOf('<td>First'));
  assert.match(first, /Shipru/);
  assert.match(first, /Gen/);
});

test('track counts include untracked cards and Gen-only tracks, and filters never show unrelated cards or echo rejected keys', async () => {
  const generated_utc = new Date().toISOString();
  const records = new Map([
    [
      LEDGER_ROWS,
      {
        generated_utc,
        rows: [
          { table: 'track', track: 'plan', title: 'Plan track' },
          { table: 'track', track: 'unused', title: 'Unused track' },
          { table: 'item', item: 'a#1', state: 'in progress', track: 'plan' },
        ],
      },
    ],
    [
      GEN_LEADS,
      {
        generated_utc,
        rows: [
          { table: 'lead_run', fire: 'gen-run', step: 'working', track: 'gen#1' },
          { table: 'lead_run', fire: 'gen-untracked', step: 'working' },
        ],
      },
    ],
    [PRAXIS_RUNS, { generated_utc, rows: [] }],
  ]);
  const server = serve(() => {}, '/next', {
    sources: {},
    s3: {
      list: async () => [],
      get: async (key) => {
        const record = records.get(key);
        if (!record) throw new Error('NoSuchKey');
        return JSON.stringify(record);
      },
    },
  });
  const get = (query: string): Promise<string> =>
    new Promise((resolve, reject) => {
      let status = 0;
      server.emit(
        'request',
        { url: `/next/p/work?${query}` },
        {
          writeHead(code: number) {
            status = code;
            return this;
          },
          end(body: string) {
            if (status === 200) resolve(body);
            else reject(new Error(`Work returned ${status}`));
          },
        },
      );
    });

  const all = await get('track=');
  assert.match(all, /All \(3\)/);
  assert.match(all, /Not in a track \(1\)/);
  assert.match(all, /href="\?track=plan">Plan track \(1\)/);
  assert.match(all, /href="\?track=gen%231">gen#1 \(1\)/);
  assert.doesNotMatch(all, /Unused track|No such track/);

  const filtered = await get('track=gen%231');
  assert.match(filtered, /gen-run/);
  assert.doesNotMatch(filtered, /a#1|gen-untracked|No such track/);

  const byHolder = await get('who=gen&track=gen%231');
  assert.match(byHolder, /href="\?who=gen"[^>]*>All \(2\)/);
  assert.match(byHolder, /fetch\("\/next\/own\/work\?who=gen&track=gen%231"\)/);
  assert.doesNotMatch(byHolder, /Plan track/);

  const unknown = await get('track=gen%231-rejected');
  assert.match(unknown, /No such track/);
  assert.match(unknown, /fetch\("\/next\/own\/work"\)/);
  assert.doesNotMatch(unknown, /rejected/);
  assert.equal(unknown.replace('<p class="problem">No such track</p>', ''), all);
});

test('a board with no record read says its counts are not known, never that nothing is in progress', () => {
  const html = page({ ledger: {}, shipru: {}, praxis: {}, gen: {} }, now);
  assert.match(html, /Not known: no record of work could be read/);
  assert.doesNotMatch(html, /<b>0<\/b><span>In progress or in review/);
  assert.doesNotMatch(html, /The the /);
});

test("a runner queued on a plan item keeps the item's open GitHub blocker, so the board never shows it free to start", () => {
  const { work } = gather(
    {
      ledger: {
        generated_utc: at,
        rows: [
          {
            table: 'item',
            item: 'a#3',
            state: 'not started',
            moved_at: at,
            track: 't',
            blocked_by: [{ item: 'b#8', url: 'https://github.com/example/b/issues/8', open: true }],
          },
        ],
      },
      shipru: { generated_utc: at, rows: [{ table: 'issue', item: 'o/a#3:o/b', stage: 'ready', taken: at }] },
      praxis: {},
      gen: {},
    },
    now,
  );
  assert.deepEqual(
    work.map((one) => [one.who, one.key, one.blocked]),
    [['Shipru', 'a#3', 'blocked by b#8 (open)']],
  );
});

for (const waits of ['proofreading', 'proof:', 'proof:pending']) {
  test(`a plan item waiting for "${waits}" whose GitHub blockers have all closed shows as to do, never still waiting`, () => {
    const { work } = gather(
      {
        ledger: {
          generated_utc: at,
          rows: [
            {
              table: 'item',
              item: 'a#4',
              state: 'waiting',
              waits_for: waits,
              moved_at: at,
              track: 't',
              blocked_by: [{ item: 'b#9', url: 'https://github.com/example/b/issues/9', open: false }],
            },
          ],
        },
        shipru: {},
        praxis: {},
        gen: {},
      },
      now,
    );
    assert.deepEqual(
      work.map((one) => [one.key, one.step, one.blocked]),
      [['a#4', 'waiting', undefined]],
    );
  });
}
