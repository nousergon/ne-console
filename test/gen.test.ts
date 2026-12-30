import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AGENTS, page, read } from '../src/gen.ts';
import { USAGE } from '../src/router.ts';

const now = new Date('2026-12-30T12:00:00Z');
const ran_at = '2026-12-30T11:55:00Z';
const store = {
  list: async () => [],
  async get(key: string) {
    if (key === USAGE)
      return JSON.stringify({
        rows: ['gen', 'neo'].map((category, i) => ({ category, day: '2026-12-29', calls: i + 7 })),
      });
    const build = /^ops\/checks\/agent-slot-(gen|neo)\/record\.json$/.exec(key);
    if (build) return JSON.stringify({ ran_at, ops_sha: build[1], cases: [{ passed: true }] });
    if (
      !/^ops\/checks\/((gen|neo)_(health|state_backup)|agent-(slot|swap)-(gen|neo)|gen_deploy)\/latest\.json$/.test(key)
    )
      throw new Error('NoSuchKey');
    return JSON.stringify({ ran_at, status: 'ok', summary: key });
  },
};

test('sharing the renderer preserves the original Gen HTML byte for byte', async () => {
  const html = page(AGENTS[0], await read(store, AGENTS[0]), 'components', now, 'work');
  assert.equal(
    createHash('sha256').update(html).digest('hex'),
    '719aebf635600d127119b8ab290ff04f8a3fab223cc65fcc452fe886358fd499',
  );
});

test('Neo keeps an unread deploy visible alongside its own health, build and calls', async () => {
  const neo = AGENTS[1];
  const html = page(neo, await read(store, neo), '', now);
  assert.match(html, /Neo is answering/);
  assert.match(html, /build neo, tested/);
  assert.match(html, /<b>8<\/b><span>Calls a day/);
  assert.match(html, /Not known: [^.]*neo_deploy/);
  assert.match(html, /neo_deploy<\/td>.*?not read.*?Its record is missing or late/);
  assert.doesNotMatch(html, /gen_health|agent-slot-gen|agent-swap-gen|gen_state_backup/);
});
