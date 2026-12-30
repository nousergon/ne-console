import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, read, WAITING } from '../src/backoffice.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-01-01T12:00:00Z');
function store(body: unknown): S3 {
  return {
    list: async () => assert.fail('The waiting record does not need a list call'),
    async get(key) {
      assert.equal(key, WAITING);
      if (body === undefined) throw new Error('S3 answered 404');
      return JSON.stringify(body);
    },
  };
}
const render = async (queue: unknown[], generatedAt = now.toISOString()): Promise<string> =>
  page(await read(store({ generated_at: generatedAt, queue })), now);

test('unknown review kinds are not dropped and keep all their raw fields', async () => {
  const other = { review: 'close', proposal_id: 'month-end', supersedes: ['old'], extra: { pending: true } };
  const out = text(await render([other]));
  assert.ok(out.includes(`## Other items waiting\n${JSON.stringify(other)}`));
});

test('a script in a waiting field is escaped without losing its text', async () => {
  const script = '<script>alert(1)</script>';
  const out = await render([{ review: 'break', headline: 'Cash does not match', our_books: { note: script } }]);
  assert.ok(!out.includes(script));
  assert.match(out, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.ok(text(out).includes(`Our books: ${JSON.stringify({ note: script })}`));
});

test('a missing or malformed record does not look like an empty queue', async () => {
  for (const body of [
    undefined,
    { generated_at: now.toISOString() },
    { queue: [] },
    { generated_at: now.toISOString(), queue: [null] },
  ]) {
    const out = page(await read(store(body)), now);
    assert.match(out, /What waits is not known/);
    assert.doesNotMatch(out, /No items are waiting/);
    assert.doesNotMatch(out, /S3 answered/);
  }
  assert.match(await render([]), /No items are waiting/);
});

test('an old queue stays visible with an out-of-date warning instead of looking current', async () => {
  const out = await render([{ review: 'audit', headline: 'Still visible' }], '2025-12-30T11:59:59Z');
  assert.match(out, /Out of date: .*more than 2 days ago/);
  assert.match(out, /Still visible/);
  assert.doesNotMatch(await render([], '2025-12-30T11:59:59Z'), /No items are waiting/);
  assert.doesNotMatch(await render([], '2025-12-30T12:00:00Z'), /Out of date/);
});

test('breaks and audits stay in separate oldest-first lists with their own journal labels', async () => {
  const out = text(
    await render([
      { review: 'audit', headline: 'Newer audit', age_trading_days: 1 },
      { review: 'break', headline: 'Newer break', age_trading_days: 0 },
      { review: 'audit', headline: 'Older audit', age_trading_days: 3, approval_journal: ['confirm'] },
      { review: 'break', headline: 'Older break', age_trading_days: 2, tier3: { approval_journal: ['post'] } },
    ]),
  );
  assert.deepEqual(
    out.split('\n').filter((line) => line.startsWith('#')),
    [
      '## Decide these: each difference between our books and IB',
      '### Older break',
      '### Newer break',
      '## Check these: changes an approved rule made on its own',
      '### Older audit',
      '### Newer audit',
    ],
  );
  assert.match(out, /Approval would post: \["post"\]/);
  assert.match(out, /Confirming would post: \["confirm"\]/);
});
