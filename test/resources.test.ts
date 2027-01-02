import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Read as Box } from '../src/platform.ts';
import type { Json } from '../src/record.ts';
import { githubLimit, page, plan, sign, whoUses } from '../src/resources.ts';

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
  // Half a day gone and 10% used is on pace for 140%: near, however early.
  const early = plan('Codex', meter(10, new Date(now.getTime() + 6.5 * 86_400_000).toISOString()), now);
  assert.equal(early.pct, 10);
  assert.match(early.note ?? '', /on pace for 140%/);
  assert.equal(sign(early), 'near');
});

test('a reading from before its reset counts the period that ended, so it reads not known', () => {
  const week = plan('Claude', meter(98, ago(5 * 60_000)), now);
  assert.equal(week.pct, undefined);
  assert.equal(sign(week), 'not known');
  const hour = githubLimit(
    {
      rows: [
        { table: 'github_limit', limit: 5000, remaining: 100, read_at: ago(10 * 60_000), resets: ago(5 * 60_000) },
      ],
    },
    now,
  );
  assert.equal(sign(hour), 'not known');
});

test('an incomplete count is a floor: memory says at least, Actions says at most left and no sign below the limit', () => {
  const box: Box = {
    units: [],
    checks: [{ id: 'box-units', found: { status: 'ok', ran_at: ago(60_000), summary: '2 units read' } }],
    faults: { rows: {}, check: {} },
    unitsAt: ago(60_000),
    host: { vcpus: 2, load_1m: 0.5, mem_available_bytes: 2 * 1_073_741_824, mem_total_bytes: 8 * 1_073_741_824 },
  } as Box;
  const services = [
    { unit: 'a.service', kind: 'service', active_state: 'active', memory_current_bytes: 300 * 1_048_576 },
    { unit: 'b.service', kind: 'service', active_state: 'active', memory_current_bytes: null },
  ];
  const minutes = {
    generated_utc: ago(60_000),
    window: { start: now.toISOString().slice(0, 10) },
    total_minutes: 419,
    projected_minutes: 500,
    daily_cap: 1150,
    repositories: [],
    complete: false,
  };
  const html = page({ box: { ...box, units: services } as Box, meters: [], minutes, shipru: {} }, now);
  assert.match(html, /at least 300 MiB by services/);
  assert.match(html, /1 of 2 services give no memory reading/);
  assert.match(html, />at most 731</);
  assert.match(html, /not known: [^<]*GitHub Actions minutes, today/);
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

test('the pace is measured at the reading, so viewing the same reading later does not change it', () => {
  // Read 75 minutes into the week at 1%: on pace for 134%.
  const resets = new Date(now.getTime() + 7 * 86_400_000 - 75 * 60_000).toISOString();
  const found = {
    meter: { observed_at: now.toISOString(), stale: false },
    weekly: { used_percent: 1, resets_at: resets },
  };
  const later = new Date(now.getTime() + 30 * 60_000);
  assert.match(plan('Claude', found, now).note ?? '', /on pace for 134%/);
  assert.match(plan('Claude', found, later).note ?? '', /on pace for 134%/);
  assert.equal(sign(plan('Claude', found, later)), 'near');
});

test('a complete Actions count with no projection to judge has no sign, so it never reads Room', () => {
  const box: Box = { units: [], checks: [], faults: { rows: {}, check: {} } };
  const minutes = {
    generated_utc: ago(60_000),
    window: { start: now.toISOString().slice(0, 10) },
    total_minutes: 100,
    daily_cap: 1150,
    repositories: [],
    complete: true,
  };
  const html = page({ box, meters: [], minutes, shipru: {} }, now);
  assert.match(html, /not known: [^<]*GitHub Actions minutes, today/);
});

const set = { write: ['a'], review: ['b'], parallel: 5 };
const switchRow = { table: 'switches', now: set, settings: set, allowed: set, chosen: false, wrong: null };
const total = { app: 'ALL', model: 'ALL', category: 'ALL', source: 'ALL', day: '2027-01-01', state: 'complete' };
const call = (app: string, model: string, calls: number, spend: number | null, unpriced = 0) => ({
  app,
  model,
  category: 'writer',
  source: 'router',
  day: '2027-01-01',
  calls,
  spend_usd: spend,
  calls_unpriced: unpriced,
  calls_failed: 0,
});

test('who uses what: each service counts once for its first owner, with the router day and Shipru places', () => {
  const held = [
    { unit: 'shipru.service', memory: 4_001 * 1_048_576, cpuPct: 30 },
    { unit: 'nous-ergon-gen.service', memory: 699 * 1_048_576, cpuPct: 5 },
    { unit: 'sshd.service', memory: 10 * 1_048_576 },
    // `gen` is a word of agent-job-gen-leads but only letters inside agent-netguard: that one is Other's.
    { unit: 'agent-job-gen-leads.service', memory: 1_048_576, cpuPct: 1 },
    { unit: 'agent-netguard.service', memory: 1_048_576 },
  ];
  const rows = [{ ...total, calls: 48 }, call('shipru', 'a', 40, 2), call('shipru', 'b', 8, 0.5)];
  const usage = { rows, written: ago(60_000), daily: {}, models: {} };
  const shipru = {
    generated_utc: ago(60_000),
    rows: [
      switchRow,
      { table: 'issue', item: 'x#1', ended: null, stage: 'reviewing' },
      { table: 'issue', item: 'x#2', ended: null, stage: 'ready' },
    ],
  };
  const found = { box: {} as Box, meters: [], minutes: {}, shipru, usage, owners: 'Shipru=shipru;Gen=gen' };
  const shown = whoUses(found, held, 8 * 1_073_741_824, 'live', now);
  assert.match(shown, />Shipru<\/td><td>4,001 MiB \(49%\)<\/td><td>30%<\/td><td>48<\/td><td>\$2\.50<\/td><td>1 of 5</);
  assert.match(shown, />Gen<\/td><td>700 MiB \(9%\)<\/td><td>6%<\/td><td>0<\/td>/);
  assert.match(shown, />Other<\/td><td>11 MiB \(0%\)<\/td><td>not known<\/td>/);
  assert.match(whoUses({ ...found, owners: undefined }, held, undefined, 'live', now), /no owners setting/);
  // No CPU per interval in the record: not known, never the since-start average.
  assert.match(
    whoUses(found, [{ unit: 'shipru.service', memory: 1 }], undefined, 'record', now),
    /<td>not known<\/td>/,
  );
});

test('who uses what reads not known, never zero or none, when a record is unusable', () => {
  const rows: Json[] = [{ ...total, calls: 48 }, call('shipru', 'a', 48, 2)];
  const shipru = { generated_utc: ago(60_000), rows: [switchRow] };
  const found = { box: {} as Box, meters: [], minutes: {}, shipru, owners: 'Shipru=shipru' };
  const held = [{ unit: 'shipru.service', memory: 1_048_576, cpuPct: 1 }];
  const row = (shown: string) => />Shipru<\/td>((<td>[^<]*<\/td>){5})/.exec(shown)?.[1] ?? '';
  const good = { rows, written: ago(60_000), daily: {}, models: {} };
  const cells = (usage: typeof good, report: Json = shipru, units: typeof held | null = held) =>
    row(whoUses({ ...found, usage, shipru: report }, units ?? undefined, undefined, 'record', now));
  const unknown = /^<td>1 MiB<\/td><td>1%<\/td><td>not known<\/td><td>not known<\/td>/;
  assert.match(cells(good), /<td>48<\/td><td>\$2\.00<\/td><td>0 of 5<\/td>$/);
  // An unpriced call, or a missing unpriced count: spend is not known, as on the Models page.
  assert.match(
    cells({ ...good, rows: [rows[0] as Json, call('shipru', 'a', 48, 2, 1)] }),
    /<td>48<\/td><td>not known</,
  );
  assert.match(
    cells({ ...good, rows: [rows[0] as Json, { ...call('shipru', 'a', 48, 2), calls_unpriced: null }] }),
    /<td>48<\/td><td>not known</,
  );
  // Rows that do not add up to every total of the day, a second total that disagrees, or an old table: not known.
  assert.match(cells({ ...good, rows: [rows[0] as Json] }), unknown);
  assert.match(cells({ ...good, rows: [...rows, { ...total, calls: 50 }] }), unknown);
  assert.match(cells({ ...good, written: ago(31 * 3_600_000) }), unknown);
  // An old Shipru report: Places not known.
  assert.match(cells(good, { ...shipru, generated_utc: ago(2 * 3_600_000) }), /<td>not known<\/td>$/);
  // An issue in hand whose record has no end field counts once however often it was tried, as on the Shipru page.
  const tried = [
    { table: 'issue', item: 'x#1', stage: 'reviewing', taken: ago(60_000) },
    { table: 'issue', item: 'x#1', stage: 'stopped', taken: ago(120_000), ended: ago(100_000) },
  ];
  assert.match(cells(good, { ...shipru, rows: [switchRow, ...tried] }), /<td>1 of 5<\/td>$/);
  // Two settings rows, or a parallel setting that is not a whole number: Places not known, as on the Shipru page.
  assert.match(cells(good, { ...shipru, rows: [switchRow, switchRow] }), /<td>not known<\/td>$/);
  const half = { ...switchRow, now: { ...set, parallel: 1.5 } };
  assert.match(cells(good, { ...shipru, rows: [half] }), /<td>not known<\/td>$/);
  // An unusable units scan: memory and CPU not known, not "no service".
  assert.match(cells(good, shipru, null), /^<td>not known<\/td><td>not known<\/td>/);
});
