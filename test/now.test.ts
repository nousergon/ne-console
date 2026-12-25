import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { lines, PRAXIS_LEASE_MS } from '../src/now.ts';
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
const run = (status: string, item: string, started: string, at: string) => ({
  status,
  issue_ref: item,
  model: 'm',
  step: 'draft',
  started_at: started,
  at,
});
const day = '2026-12-24';

test('a working run past its lease reads Not responding, never Working', async () => {
  const s3 = store({
    [`r/${day}/praxis/a/main.json`]: run(
      'working',
      'x#1',
      ago(PRAXIS_LEASE_MS + 120_000),
      ago(PRAXIS_LEASE_MS + 60_000),
    ),
  });
  const found = await lines(s3, { praxisRuns: 'r/' }, now);
  assert.deepEqual(
    found.map((line) => [line.state, line.item]),
    [
      ['Not responding', 'x#1'],
      ['Unknown', undefined],
    ],
  );
});

test('a run replaced by a later run of the same item is not shown as stuck', async () => {
  const s3 = store({
    [`r/${day}/praxis/a/main.json`]: run('working', 'x#1', ago(PRAXIS_LEASE_MS * 2), ago(PRAXIS_LEASE_MS * 2)),
    [`r/${day}/praxis/b/main.json`]: run('working', 'x#1', ago(60_000), ago(30_000)),
  });
  const found = await lines(s3, { praxisRuns: 'r/' }, now);
  assert.deepEqual(
    found.map((line) => line.state),
    ['Working'],
  );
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
  const unreadable = await lines(failing, { praxisRuns: 'r/', shipru: 's.json' }, now);
  assert.deepEqual(
    unreadable.map((line) => line.state),
    ['Unknown', 'Unknown'],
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
  const server = serve(() => {}, '', { s3: store({}), sources: { praxisRuns: 'r/' } });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const answer = await fetch(`http://127.0.0.1:${port}/own/home`);
  const inherited = await fetch(`http://127.0.0.1:${port}/own/constructor`);
  server.close();
  assert.equal(inherited.status, 404);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /Unknown/);
});

test('a run that ended after midnight is not shown working from its record of the day before', async () => {
  const started = '2026-12-23T23:50:00Z';
  const s3 = store({
    'r/2026-12-23/praxis/run1/main.json': run('working', 'x#1', started, '2026-12-23T23:55:00Z'),
    [`r/${day}/praxis/run1/main.json`]: run('ended', 'x#1', started, '2026-12-24T00:05:00Z'),
  });
  assert.deepEqual(
    (await lines(s3, { praxisRuns: 'r/' }, now)).map((line) => [line.state, line.item]),
    [['Idle', 'x#1']],
  );
});

test('a run record that could not be read makes Praxis Unknown, never Idle', async () => {
  const s3 = store({
    [`r/${day}/praxis/a/main.json`]: run('ended', 'x#1', ago(600_000), ago(300_000)),
    [`r/${day}/praxis/b/main.json`]: FAILS,
  });
  assert.deepEqual(
    (await lines(s3, { praxisRuns: 'r/' }, now)).map((line) => line.state),
    ['Unknown'],
  );
});

test('a Shipru issue whose tries keep failing, or that has not left its step within the lease, is stuck, not working', async () => {
  const { shipru } = await import('../src/now.ts');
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
