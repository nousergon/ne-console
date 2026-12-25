import assert from 'node:assert/strict';
import { test } from 'node:test';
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
      diskRecord: {},
      faults: { rows: {}, check: {} },
      checks: [{ id: 'alert-delivery', found: { status: 'ok', ran_at: hoursAgo(9), cadence_minutes: 180 } }],
    },
    '',
    now,
  );
  assert.doesNotMatch(html, /a test alert reached the log/);
  assert.match(html, /out of date/);
});
