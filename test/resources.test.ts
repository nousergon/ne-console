import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Read as Box } from '../src/platform.ts';
import { githubLimit, page, plan, sign } from '../src/resources.ts';

const now = new Date('2027-01-01T20:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const meter = (used: number, resets: string) => ({
  meter: { observed_at: ago(60_000), stale: false },
  weekly: { used_percent: used, resets_at: resets },
});

test('a plan on pace to use its whole week before the reset is near the limit even below 80% used', () => {
  // 4 of 7 days gone, 65% used: on pace for 114%.
  const row = plan('Claude', meter(65, new Date(now.getTime() + 3 * 86_400_000).toISOString()), now);
  assert.equal(row.used, '65%');
  assert.match(row.note ?? '', /on pace for 114%/);
  assert.equal(sign(row), 'near');
  // Early in the week the pace says nothing: only what is used counts.
  const early = plan('Codex', meter(10, new Date(now.getTime() + 6.5 * 86_400_000).toISOString()), now);
  assert.equal(early.pct, 10);
  assert.equal(sign(early), 'room');
});

test('a stale plan meter or a missing GitHub limit reads not known, never a figure', () => {
  const stale = plan('Claude', { meter: { observed_at: ago(3 * 3_600_000), stale: false }, weekly: {} }, now);
  assert.equal(stale.pct, undefined);
  assert.equal(sign(stale), 'not known');
  assert.equal(githubLimit({ rows: [] }, now).pct, undefined);
  const limit = githubLimit(
    { rows: [{ table: 'github_limit', limit: 5000, remaining: 500, read_at: ago(60_000), resets: ago(-600_000) }] },
    now,
  );
  assert.equal(limit.left, '500');
  assert.equal(sign(limit), 'near');
});

test('the page names what is near a limit and says each reading time, and an unreadable server is not known', () => {
  const box: Box = { units: [], checks: [], faults: { rows: {}, check: {} } };
  const html = page(
    {
      box,
      meters: [{ name: 'Claude', found: meter(65, new Date(now.getTime() + 3 * 86_400_000).toISOString()) }],
      minutes: {},
      shipru: {},
    },
    now,
  );
  assert.match(html, /At or near a limit: Claude plan, this week \(near the limit\)/);
  assert.match(html, />Server memory<\/td>(<td>[^<]*<\/td>){3}<td>not known<\/td>/);
  assert.doesNotMatch(html, /Every resource/);
  assert.match(html, /not known: Server memory, Server CPU/);
});
