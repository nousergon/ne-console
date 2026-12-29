import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gather, limits, MIN_SAMPLES, page } from '../src/work.ts';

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
        rows: [{ table: 'lead_run', fire: 'f1', track: 'o/b#9', step: 'working', since: at }],
      },
    },
    now,
  );
  const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td>/g)].map((found) => found[1]);
  // A runner's own track field that names no plan track (here an issue) makes no row of its own.
  assert.deepEqual(rows, ['Not in a track', 'First', 'Second']);
  const first = html.slice(html.indexOf('Not in a track'), html.indexOf('<td>First'));
  assert.match(first, /Shipru/);
  assert.match(first, /Gen/);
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

test('a track filter never shows a card from another track or one with no track', () => {
  const found = {
    ledger: {
      generated_utc: at,
      rows: [
        { table: 'track', track: 'plans#1', title: 'First', rank: 1 },
        { table: 'track', track: 'plans#2', title: 'Second', rank: 2 },
        { table: 'item', item: 'a#1', state: 'in progress', moved_at: at, track: 'plans#1' },
        { table: 'item', item: 'a#2', state: 'in progress', moved_at: at, track: 'plans#2' },
      ],
    },
    shipru: {
      generated_utc: at,
      rows: [{ table: 'issue', item: 'o/tracker#5:o/b', stage: 'drafting', taken: at }],
    },
    praxis: {},
    gen: {},
  };
  const first = page(found, now, undefined, 'plans#1');
  assert.match(first, /First \(1\)/);
  assert.match(first, /a#1/);
  assert.doesNotMatch(first, /a#2/);
  assert.doesNotMatch(first, /tracker#5/);
  const all = page(found, now);
  assert.match(all, /a#2/);
  assert.match(all, /tracker#5/);
});

test('a track with cards but no track row stays a valid filter when its holder has no matching card', () => {
  const found = {
    ledger: {
      generated_utc: at,
      rows: [
        { table: 'item', item: 'a#1', state: 'in progress', moved_at: at, track: 'plans#1' },
        { table: 'item', item: 'a#2', state: 'in progress', moved_at: at, track: 'plans#2' },
      ],
    },
    shipru: { generated_utc: at, rows: [] },
    praxis: { generated_utc: at, rows: [] },
    gen: { generated_utc: at, rows: [] },
  };
  const html = page(found, now, 'Gen', 'plans#2');
  assert.doesNotMatch(html, /No such track/);
  assert.doesNotMatch(html, /a#1/);
  assert.match(html, /No work on the board/);
});

test('the track counts include cards outside every track so they add up to the board', () => {
  const html = page(
    {
      ledger: {
        generated_utc: at,
        rows: [
          { table: 'track', track: 'plans#1', title: 'First', rank: 1 },
          { table: 'item', item: 'a#1', state: 'in progress', moved_at: at, track: 'plans#1' },
          { table: 'item', item: 'tracker#6', state: 'in progress', moved_at: at, track: '' },
        ],
      },
      shipru: { generated_utc: at, rows: [] },
      praxis: { generated_utc: at, rows: [] },
      gen: { generated_utc: at, rows: [] },
    },
    now,
  );
  assert.match(html, /First \(1\)/);
  assert.match(html, /Not in a track \(1\)/);
});
