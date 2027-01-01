import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { AGENTS, page, read } from '../src/gen.ts';
import { USAGE } from '../src/router.ts';

const now = new Date('2026-12-24T18:00:00Z');
const ran_at = '2026-12-24T17:30:00Z';
const neoChecks = ['neo_health', 'agent-slot-neo', 'agent-swap-neo', 'neo_deploy', 'neo_state_backup'];
const available = [
  'gen_health',
  'agent-slot-gen',
  'agent-swap-gen',
  'gen_deploy',
  'gen_state_backup',
  ...neoChecks.filter((id) => id !== 'neo_deploy'),
].map((id) => `ops/checks/${id}/latest.json`);
const store = {
  list: async () => [],
  async get(key: string) {
    if (key === USAGE)
      return JSON.stringify({
        rows: [
          { day: '2026-12-23', day_end: ran_at, category: 'gen', calls: 11, spend_usd: 1 },
          { day: '2026-12-23', day_end: ran_at, category: 'neo', calls: 23, spend_usd: 2 },
        ],
      });
    if (key === 'ops/checks/agent-slot-gen/record.json')
      return JSON.stringify({ ran_at, cases: [{ passed: false, case: 'greeting' }] });
    if (key === 'ops/checks/agent-slot-neo/record.json')
      return JSON.stringify({ ran_at, cases: [{ passed: true }, { passed: true }] });
    if (!available.includes(key)) throw new Error('S3 answered 404');
    return JSON.stringify({ ran_at, status: 'ok' });
  },
};

test('a missing lead record leaves the rest of Gen unchanged', async () => {
  const html = page(AGENTS[0], await read(store, AGENTS[0]), '<p>Components</p>', now, '<p>Work</p>');
  const missing =
    '<h2>What the leads did, last 24 hours</h2><p class="problem">What the leads did is not known. The Gen lead record could not be read.</p>';
  assert.ok(html.includes(`<p>Work</p>${missing}`));
  assert.equal(
    createHash('sha256').update(html.replace(missing, '')).digest('hex'),
    '3ebe561e5667f1086f4663f7072c35226909c0a6d8fe95b1fc68c0c6b6609ff1',
  );
});

test('Neo shows its own calls and tests and names its missing deploy check as not known', async () => {
  const neo = AGENTS[1];
  const found = await read(store, neo);
  assert.deepEqual(
    found.checks.map(({ id }) => id),
    neoChecks,
  );
  const html = page(neo, found, '', now);
  assert.match(html, /Neo is answering; its newest build passed 2 of 2/);
  assert.match(html, /<b>23<\/b><span>Calls a day/);
  assert.match(html, /Not known: neo_deploy/);
  assert.match(html, /neo_deploy<\/td>.*Its record is missing or late/);
  assert.doesNotMatch(html, /Gen|What the leads did|S3 answered/);
});
