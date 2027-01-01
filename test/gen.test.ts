import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AGENTS, page, read } from '../src/gen.ts';
import { USAGE } from '../src/router.ts';
import { text } from '../src/text.ts';
import { GEN_LEADS, LEDGER_ROWS } from '../src/work.ts';

const now = new Date('2026-12-24T18:00:00Z');
const ran_at = '2026-12-24T17:30:00Z';
const neoChecks = ['neo_health', 'agent-slot-neo', 'agent-swap-neo', 'gen_deploy', 'neo_state_backup'];
const available = ['gen_health', 'agent-slot-gen', 'agent-swap-gen', 'gen_state_backup', ...neoChecks].map(
  (id) => `ops/checks/${id}/latest.json`,
);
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

test('Gen keeps calls recorded under its old category and shows its own failed conversation test', async () => {
  const html = page(AGENTS[0], await read(store, AGENTS[0]), '<p>Components</p>', now, '<p>Work</p>');
  assert.match(html, /Gen is answering; its newest build passed 0 of 1/);
  assert.match(html, /<b>11<\/b><span>Calls a day/);
  assert.match(html, /<td>gen<\/td><td>11<\/td><td>not known<\/td><td>\$1\.00<\/td>/);
  assert.match(html, /greeting.*<p>Work<\/p>.*<p>Components<\/p>/);
});

test('Gen links the ledger title in the lead summary and each run only while the ledger is fresh', async () => {
  const track = 'sample/plans#139';
  const rows = Array.from({ length: 37 }, (_, i) => ({ table: 'lead_run', track, taken: ran_at, fire: String(i) }));
  const show = async (generated_utc: string) => {
    const get = async (key: string) => {
      if (key === GEN_LEADS) return JSON.stringify({ generated_utc: ran_at, rows });
      if (key === LEDGER_ROWS)
        return JSON.stringify({
          generated_utc,
          rows: [{ table: 'track', track: 'plans#139', title: 'Shipru lands reliably' }],
        });
      return store.get(key);
    };
    return page(AGENTS[0], await read({ ...store, get }, AGENTS[0]), '', now);
  };
  const html = await show(ran_at);
  assert.match(text(html), /Shipru lands reliably · Runs: 37/);
  const link =
    /<a href="https:\/\/github\.com\/sample\/plans\/issues\/139"[^>]*title="sample\/plans#139">Shipru lands reliably<\/a>/g;
  assert.equal(html.match(link)?.length, rows.length + 1);
  const stale = await show('2026-12-23T17:30:00Z');
  assert.ok(stale.includes(`<p>${track} · Runs: 37`));
  assert.ok(stale.includes(`<td>${track}</td>`));
});

test('Gen cannot label a lead with conflicting titles or another owner’s track', () => {
  const tracks = ['sample/plans#1', 'sample/plans#2'];
  const leads = { generated_utc: ran_at, rows: tracks.map((track) => ({ table: 'lead_run', track, taken: ran_at })) };
  const ledger = {
    generated_utc: ran_at,
    rows: [
      { table: 'track', track: 'plans#1', title: 'First' },
      { table: 'track', track: 'plans#1', title: 'Second' },
      { table: 'track', track: 'other/plans#2', title: 'Other' },
    ],
  };
  const html = page(AGENTS[0], { checks: [], tests: {}, usage: [], leads, ledger }, '', now);
  for (const track of tracks) assert.ok(html.includes(`<p>${track} · Runs: 1`));
});

async function genUsage(rows: object[]) {
  const { figures } = JSON.parse(readFileSync('ne_console/figures.json', 'utf8'));
  const query = figures.find(
    (one: { page: string; label: string }) => one.page === 'gen' && one.label === 'Calls a day',
  );
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE usage(j)');
    const insert = db.prepare('INSERT INTO usage VALUES (?)');
    for (const row of rows) insert.run(JSON.stringify(row));
    const [calls] = Object.values(db.prepare(query.sql).get() ?? {});
    const get = async (key: string) => (key === USAGE ? JSON.stringify({ rows }) : store.get(key));
    const html = page(AGENTS[0], await read({ ...store, get }, AGENTS[0]), '', now);
    assert.ok(html.includes(`<b>${calls ?? '–'}</b><span>Calls a day`), 'the daily check disagrees with Gen');
    return html;
  } finally {
    db.close();
  }
}

test('Gen sums the newest day across kinds and lists the busiest kind first across models', async () => {
  const day = '2026-12-23';
  const html = await genUsage([
    { day: '2026-12-22', category: 'gen', calls: 50, spend_usd: 5 },
    { day, app: 'gen', category: 'reply', calls: 4, spend_usd: 1 },
    { day, app: 'gen', category: 'reply', calls: 1, calls_failed: 0, spend_usd: 0.5 },
    { day, app: 'gen', category: 'lead', model: 'a', calls: 3, calls_failed: 1, spend_usd: 2 },
    { day, app: 'gen', category: 'lead', model: 'b', calls: 4, calls_failed: 2, spend_usd: 1 },
  ]);
  assert.match(html, /<b>12<\/b><span>Calls a day.*\$4\.50/);
  assert.match(html, /Calls: 2026-12-22 50, 2026-12-23 12/);
  assert.match(html, /Calls by kind of work.*Kind of work.*Calls.*Failed.*Spend/);
  const lead = '<td>lead</td><td>7</td><td>3</td><td>$3.00</td>';
  const reply = '<td>reply</td><td>5</td><td>not known</td><td>$1.50</td>';
  assert.ok(html.includes(`${lead}</tr><tr>${reply}`));
  assert.doesNotMatch(html, /<td>gen<\/td>/);
});

test('zero spend with output tokens shows a plan on both the agent tile and the work row', async () => {
  const html = await genUsage([
    { day: '2026-12-23', app: 'gen', category: 'reply', calls: 10, calls_failed: 0, spend_usd: 0, output_tokens: 20 },
  ]);
  assert.match(html, /Calls a day<\/span><small>on a plan; figures for/);
  assert.ok(html.includes('<td>reply</td><td>10</td><td>0</td><td>on a plan</td>'));
});

test('five failed calls without a price cannot hide the price of ninety agent calls', async () => {
  const row = { day: '2026-12-23', app: 'gen', category: 'reply' };
  const html = await genUsage([
    { ...row, model: 'a', calls: 90, calls_failed: 0, spend_usd: 2 },
    { ...row, model: 'b', calls: 5, calls_failed: 5 },
  ]);
  assert.match(html, /Calls a day<\/span><small>\$2\.00; figures for/);
  assert.ok(html.includes('<td>reply</td><td>95</td><td>5</td><td>$2.00</td>'));
});

test('Gen never counts Neo replies or falls back to category when another app is named', async () => {
  const row = { day: '2026-12-23', app: 'neo', calls: 8, spend_usd: 1 };
  const html = await genUsage([
    { ...row, category: 'reply' },
    { ...row, category: 'gen' },
  ]);
  assert.match(html, /<b>–<\/b><span>Calls a day.*no usage recorded/);
  assert.match(html, /Calls by kind of work<\/h2><p>No usage recorded\.<\/p>/);
});

test('aggregate rows and unreadable days cannot create usage for Gen', async () => {
  const row = { app: 'gen', category: 'reply', calls: 8 };
  const day = '2026-12-23';
  const html = await genUsage([
    row,
    { ...row, day: '2026-02-30' },
    { ...row, day, category: 'ALL' },
    { ...row, day, source: 'ALL' },
    { ...row, day, model: 'ALL' },
  ]);
  assert.match(html, /No usage recorded\./);
});

test('partial usage cannot turn missing counts or spend into zero', async () => {
  const row = { day: '2026-12-23', app: 'gen', category: 'job' };
  const html = await genUsage([
    { ...row, calls: 3, calls_failed: 0, spend_usd: 1 },
    { ...row, calls_failed: 0 },
  ]);
  assert.match(html, /<b>–<\/b><span>Calls a day.*not known; figures for/);
  assert.ok(html.includes('<td>job</td><td>not known</td><td>not known</td><td>not known</td>'));
  assert.match(html, /No points yet/);
});

test('Neo shows its own calls and tests and reads only the shared deploy check', async () => {
  const neo = AGENTS[1];
  const deploy = 'ops/checks/gen_deploy/latest.json';
  const requested: string[] = [];
  const get = async (key: string) => {
    if (key.endsWith('_deploy/latest.json')) requested.push(key);
    if (key === deploy) return JSON.stringify({ ran_at, status: 'ok', label: 'Shared deploy' });
    return store.get(key);
  };
  const found = await read({ ...store, get }, neo);
  assert.deepEqual(requested, [deploy]);
  assert.deepEqual(
    found.checks.map(({ id }) => id),
    neoChecks,
  );
  const html = page(neo, found, '', now);
  assert.match(html, /Neo is answering; its newest build passed 2 of 2/);
  assert.match(html, /<b>23<\/b><span>Calls a day/);
  assert.match(html, /Shared deploy<\/td><td>ok<\/td>/);
  assert.doesNotMatch(html, /Gen|S3 answered/);
});
