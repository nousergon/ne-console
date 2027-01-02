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
