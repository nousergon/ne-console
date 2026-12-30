import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECISIONS, page, read, WAITING } from '../src/backoffice.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-01-01T12:00:00Z');
function store(body: unknown): S3 {
  return {
    list: async () => [],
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
      '## Decided, newest first',
    ],
  );
  assert.match(out, /Approval would post: \["post"\]/);
  assert.match(out, /Confirming would post: \["confirm"\]/);
});

function decisions(files: string[], get: S3['get']): S3 {
  const waiting = store({ generated_at: now.toISOString(), queue: [] });
  return {
    async list(prefix) {
      assert.equal(prefix, DECISIONS);
      return files.map((file) => ({ key: prefix + file, modified: now }));
    },
    get: (key) => (key === WAITING ? waiting.get(key) : get(key)),
  };
}

test('only the newest 200 decision keys are read even when the oldest is listed first', async () => {
  const recent = Array.from({ length: 200 }, (_, index) => `2026-01-01/${index}.json`);
  const reads: string[] = [];
  const s3 = decisions(['2025-12-31/old.json', ...recent, '2026-01-01/', '2026-02-30/bad.json'], async (key) => {
    reads.push(key);
    return JSON.stringify({ decided_at: now.toISOString() });
  });
  const out = text(page(await read(s3), now));
  assert.deepEqual(reads.sort(), recent.map((file) => DECISIONS + file).sort());
  assert.match(out, /200 newest of 201/);
});

test('decision rows follow the actual decision time and keep escaped fields in the text view', async () => {
  const s3 = decisions(['2026-01-01/a.json', '2026-01-01/b.json'], async (key) =>
    JSON.stringify({
      decided_at: key.endsWith('a.json') ? now.toISOString() : '2026-01-01T13:00:00+02:00',
      decided_by: 'reviewer',
      verdict: 'approve',
      class: 'break',
      trading_day: '2025-12-31',
      proposed_nature: 'fee',
      proposed_action: 'check',
      decided_nature: 'interest',
      decided_action: 'post',
      note: '<script>note</script>',
      proposal_id: 'p1',
    }),
  );
  const out = page(await read(s3), now);
  assert.doesNotMatch(out, /<script>/);
  const lines = text(out)
    .split('\n')
    .filter((line) => line.startsWith('| 2026'));
  assert.deepEqual(
    lines,
    [now.toISOString(), '2026-01-01T13:00:00+02:00'].map(
      (at) =>
        `| ${at} | reviewer | approve | break | 2025-12-31 | fee | check | interest | post | <script>note</script> | p1 |`,
    ),
  );
});

test('failed and malformed decision reads each leave a dated row without the error text', async () => {
  const s3 = decisions(['2026-01-01/a.json', '2025-12-31/b.json'], async (key) => {
    if (key.endsWith('a.json')) throw new Error('S3 answered 403');
    return '{';
  });
  const out = text(page(await read(s3), now));
  assert.match(out, /2026-01-01: decision could not be read/);
  assert.match(out, /2025-12-31: decision could not be read/);
  assert.doesNotMatch(out, /S3 answered/);
});

test('a failed listing leaves the waiting queue visible and cannot claim there are no decisions', async () => {
  const s3 = store({ generated_at: now.toISOString(), queue: [] });
  assert.match(page(await read(s3), now), /No decision recorded/);
  s3.list = async () => {
    throw new Error('S3 answered 403');
  };
  const found = await read(s3);
  assert.ok('problem' in found);
  const out = text(page(found, now));
  assert.match(out, /No items are waiting/);
  assert.match(out, /decided list is not known/);
  assert.doesNotMatch(out, /No decision recorded|S3 answered/);
});
