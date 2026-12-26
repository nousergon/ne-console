import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asks } from '../src/actions.ts';
import { record } from '../src/record.ts';
import type { S3 } from '../src/s3.ts';

const now = new Date('2026-12-24T18:00:00Z');
const store = (objects: Record<string, unknown>): S3 => ({
  list: async () => [],
  get: async (key) => {
    if (!(key in objects)) throw new Error('missing');
    return JSON.stringify(objects[key]);
  },
});

test('an empty list from a stopped check never reads as nothing waiting on you', async () => {
  const stale = store({
    'c/latest.json': { status: 'ok', ran_at: '2026-12-24T10:00:00Z', valid_until: '2026-12-24T11:30:00Z' },
    'c/rows.json': { generated_utc: '2026-12-24T10:00:00Z', rows: [] },
  });
  const shown = asks(await record(stale, 'c/', 'list of asks'), now);
  assert.match(shown, /out of date/);
  assert.doesNotMatch(shown, /Nothing is waiting/);
  const unreadable = asks(await record(store({}), 'c/', 'list of asks'), now);
  assert.match(unreadable, /could not be read/);
  assert.doesNotMatch(unreadable, /Nothing is waiting/);
});

test('an ask title is shown as text, never as markup', async () => {
  const fresh = store({
    'c/latest.json': { status: 'ok', ran_at: '2026-12-24T17:20:00Z', valid_until: '2026-12-24T18:50:00Z' },
    'c/rows.json': {
      generated_utc: '2026-12-24T17:20:00Z',
      rows: [{ repo: 'o/r', number: 7, title: '<script>x</script>', outcome: 'UNMET', reason: '' }],
    },
  });
  const shown = asks(await record(fresh, 'c/', 'list of asks'), now);
  assert.doesNotMatch(shown, /<script>/);
  assert.match(shown, /Waiting on you/);
});

test('a list read while fresh reads out of date once its valid-until passes, though the read is reused', async () => {
  const read = await record(
    store({
      'c/latest.json': { status: 'ok', ran_at: '2026-12-24T16:20:00Z', valid_until: '2026-12-24T17:59:00Z' },
      'c/rows.json': { generated_utc: '2026-12-24T16:20:00Z', rows: [] },
    }),
    'c/',
    'list of asks',
  );
  assert.match(asks(read, new Date('2026-12-24T17:58:00Z')), /Nothing is waiting/);
  assert.match(asks(read, now), /out of date/);
});

test('a red-line pull request links to the pull request, and an ask due later is not counted as waiting', async () => {
  const { waiting } = await import('../src/actions.ts');
  const rows = [
    {
      repo: 'o/r',
      number: 7,
      kind: 'pull',
      title: 'p',
      outcome: 'APPROVAL',
      reason: 'owner, red line 3 · Operator: none',
    },
    { repo: 'o/r', number: 8, title: 'later', outcome: 'UNMET', reason: '', due: '2027-01-05' },
    { repo: 'o/r', number: 9, title: 'today', outcome: 'UNMET', reason: '', due: '2026-12-24' },
  ];
  const fresh = store({
    'c/latest.json': { status: 'ok', ran_at: '2026-12-24T17:20:00Z', valid_until: '2026-12-24T18:50:00Z' },
    'c/rows.json': { generated_utc: '2026-12-24T17:20:00Z', rows },
  });
  const shown = asks(await record(fresh, 'c/', 'list of asks'), now);
  assert.match(shown, /href="https:\/\/github.com\/o\/r\/pull\/7"/);
  assert.match(shown, /waits for your approval\. \(owner, red line 3\)<\/td>/);
  assert.doesNotMatch(shown, /o\/r#8/);
  assert.match(shown, /1 more is due later, the first on 2027-01-05/);
  assert.equal(waiting(rows, now), 2);
});
