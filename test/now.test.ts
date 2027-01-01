import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { judge, lines, shipru, table } from '../src/now.ts';
import type { S3 } from '../src/s3.ts';

const now = new Date('2026-12-24T18:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const FAILS = Symbol('fails');
const store = (objects: Record<string, unknown>): S3 => ({
  list: async (prefix) =>
    Object.keys(objects)
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ key, modified: now })),
  get: async (key) => {
    if (!(key in objects) || objects[key] === FAILS) throw new Error('missing');
    return JSON.stringify(objects[key]);
  },
});

test('an unreadable or stale source reads Unknown or Not responding, never Idle', async () => {
  const failing: S3 = {
    list: async () => {
      throw new Error('denied');
    },
    get: async () => {
      throw new Error('denied');
    },
  };
  const unreadable = await lines(failing, { shipru: 's.json' }, now);
  assert.deepEqual(
    unreadable.map((line) => line.state),
    ['Unknown'],
  );
  const stale = store({
    's.json': { ran_at: ago(16 * 60_000), rows: [{ table: 'feed', worker: 'ok' }] },
  });
  assert.deepEqual(
    (await lines(stale, { shipru: 's.json' }, now)).map((line) => line.state),
    ['Not responding'],
  );
  assert.deepEqual(
    (await lines(undefined, {}, now)).map((line) => line.state),
    ['Unknown'],
  );
});

test('an own page refresh answers from the records, and an inherited name is no page', async () => {
  const server = serve(() => {}, '', { s3: store({}), sources: { shipru: 's.json' } });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const answer = await fetch(`http://127.0.0.1:${port}/own/home`);
  const inherited = await fetch(`http://127.0.0.1:${port}/own/constructor`);
  server.close();
  assert.equal(inherited.status, 404);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /Unknown/);
});

test('a Shipru issue whose tries keep failing, or that has not left its step within the lease, is stuck, not working', () => {
  const report = (row: Record<string, unknown>) => ({
    report: {
      ran_at: ago(60_000),
      rows: [
        { table: 'feed', worker: 'ok' },
        { table: 'issue', item: 'o/r#1', stage: 'reviewing', taken: ago(3_600_000), ended: null, ...row },
      ],
    },
  });
  assert.equal(shipru(report({ trouble: null, tries: 0, stage_minutes: 10 }), now)[0]?.state, 'Working');
  const failing = shipru(report({ trouble: 'credential', tries: 16, stage_minutes: 10 }), now)[0];
  assert.equal(failing?.state, 'Stuck');
  assert.match(failing?.note ?? '', /16 tries in a row ended by credential/);
  assert.equal(shipru(report({ trouble: null, tries: 0, stage_minutes: 267 }), now)[0]?.state, 'Stuck');
});

test('a Shipru issue still in its queue reads as waiting to start, and a long step reads in hours', () => {
  const report = (row: Record<string, unknown>) => ({
    report: {
      ran_at: ago(60_000),
      rows: [
        { table: 'feed', worker: 'ok' },
        { table: 'issue', item: 'o/r#1', taken: ago(55 * 60_000), ended: null, tries: 0, ...row },
      ],
    },
  });
  const queued = shipru(report({ stage: 'ready', stage_minutes: 55 }), now);
  assert.equal(queued[0]?.state, 'Waiting to start');
  assert.match(table(queued, now), /<td>55 min<\/td>/);
  const stuck = shipru(report({ stage: 'landing', stage_minutes: 1365, taken: ago(1365 * 60_000) }), now);
  assert.equal(stuck[0]?.state, 'Stuck');
  assert.match(stuck[0]?.note ?? '', /in landing for 23 h/);
  assert.match(table(stuck, now), /<td>23 h<\/td>/);
});

test('a listed landing waits for the operator behind a stuck review and working issues', () => {
  const pull = 'https://github.com/o/r/pull/1';
  const issue = { table: 'issue', ended: null, stage_minutes: 300, pull };
  const rows = [
    { table: 'feed', worker: 'ok' },
    { ...issue, stage: 'landing' },
    { ...issue, stage: 'reviewing' },
    { table: 'issue', ended: null, stage: 'landing' },
  ];
  const found = { configured: true, shipru: { report: { ran_at: ago(60_000), rows } } };
  const result = judge(found, now, new Set([pull]));
  assert.deepEqual(
    result.map(({ step, state }) => [step, state]),
    [
      ['reviewing', 'Stuck'],
      ['landing', 'Working'],
      ['landing', 'Waits for you'],
    ],
  );
  assert.equal(result[2]?.note, 'its change waits for your merge');
});

const warning = 'Agent "x" failed in 3 sessions';
const reported = (
  issues: Record<string, unknown>[],
  ran_at = ago(60_000),
  feed: { worker?: unknown } = { worker: warning },
) =>
  shipru(
    { report: { ran_at, rows: [{ table: 'feed', ...feed }, ...issues.map((row) => ({ table: 'issue', ...row }))] } },
    now,
  );

test('a model failure does not hide a working issue', () => {
  const [line] = reported([{ ended: null }]);
  assert.equal(line?.state, 'Working');
  assert.equal(line?.note, warning);
});

test('a worker warning follows the stuck reason only on the first issue', () => {
  const [first, second] = reported([{ stage: 'reviewing', stage_minutes: 267 }, { ended: null }]);
  assert.equal(first?.state, 'Stuck');
  assert.equal(first?.note, `in reviewing for 4 h; ${warning}`);
  assert.equal(second?.state, 'Working');
  assert.equal(second?.note, undefined);
});

test('an issue finished exactly an hour ago still shows Idle with the warning', () => {
  const [line] = reported([{ ended: ago(3_600_000) }]);
  assert.equal(line?.state, 'Idle');
  assert.equal(line?.note, `Last finished item shown. ${warning}`);
});

test('old, broken or future end times cannot clear Not responding', () => {
  for (const ended of [ago(2 * 3_600_000), 'broken', ago(-60_000)]) {
    assert.deepEqual(reported([{ ended }]), [{ runner: 'Shipru', state: 'Not responding', note: warning }]);
  }
});

test('an open issue cannot revive a late report', () => {
  assert.equal(reported([{ ended: null }], ago(16 * 60_000))[0]?.state, 'Not responding');
});

test('an open issue cannot replace a missing or non-text worker', () => {
  for (const feed of [{}, { worker: 1 }]) {
    assert.deepEqual(reported([{ ended: null }], ago(60_000), feed), [
      { runner: 'Shipru', state: 'Not responding', note: 'Its report does not say whether it runs.' },
    ]);
  }
});
