import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gather, limits, MIN_SAMPLES } from '../src/work.ts';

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
