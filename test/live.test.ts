import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FRESH_MS, PAUSE_MS, reader } from '../src/live.ts';
import { serve } from '../src/main.ts';
import { page, serverNow } from '../src/resources.ts';

/** A fixture server: 2 CPUs, 8 GiB with 2 GiB free. */
function server(busy: number) {
  const root = mkdtempSync(join(tmpdir(), 'live-'));
  write(root, busy);
  return root;
}
function write(root: string, busy: number) {
  mkdirSync(join(root, 'proc'), { recursive: true });
  writeFileSync(join(root, 'proc/meminfo'), 'MemTotal:        8388608 kB\nMemAvailable:    2097152 kB\n');
  writeFileSync(join(root, 'proc/stat'), `cpu  ${busy} 0 0 ${busy + 800} 0 0 0 0 0 0\ncpu0 1 0 0 1\ncpu1 1 0 0 1\n`);
}
const clocks = (at: () => number) => [at, () => 0] as const;

test('CPU busy is the difference of two readings, and the first reading has none', async () => {
  const root = server(100);
  let at = 0;
  const read = reader(() => {}, root, ...clocks(() => at));
  assert.equal((await read())?.cpuPct, undefined);
  write(root, 600);
  at = 5_000;
  const second = await read();
  assert.equal(second?.cpuPct, 50);
  assert.equal(second?.memTotal, 8 * 1_073_741_824);
  assert.equal(second?.memAvailable, 2 * 1_073_741_824);
});

test('ten requests in 3 s share one reading, so the server is read once', async () => {
  const lines: string[] = [];
  let at = 0;
  const read = reader((event) => lines.push(event), server(1), ...clocks(() => at));
  await Promise.all(Array.from({ length: 5 }, () => read()));
  for (; at < 3_000; at += 600) await read();
  assert.deepEqual(lines, ['live reading']);
});

test('a reading slower than 50 ms stops live reading for an hour', async () => {
  const lines: string[] = [];
  let at = 0;
  let clock = 0;
  const read = reader(
    (event) => lines.push(event),
    server(1),
    () => at,
    () => (clock += 80),
  );
  assert.equal(await read(), undefined);
  assert.deepEqual(lines, ['live reading', 'live reading paused']);
  at = PAUSE_MS - 1;
  assert.equal(await read(), undefined);
  assert.equal(lines.length, 2);
});

test('CPU after a gap longer than a minute is an old average, so it is not shown as now', async () => {
  const root = server(100);
  let at = 0;
  const read = reader(() => {}, root, ...clocks(() => at));
  await read();
  write(root, 600);
  at = 120_000;
  assert.equal((await read())?.cpuPct, undefined);
});

test('the server table shows each figure to the second it was read, and nothing once the reading is 10 s old', () => {
  const at = Date.parse('2027-01-02T01:00:05Z');
  const live = { at, memTotal: 8 * 1_073_741_824, memAvailable: 2 * 1_073_741_824, cpus: 2, cpuPct: 50, span: 5_000 };
  const shown = serverNow(live, new Date(at + 1_000));
  assert.match(
    shown,
    />Memory in use<\/td><td>8\.0 GiB<\/td><td>6\.0 GiB<\/td><td>2\.0 GiB<\/td><td>Fri, Jan 1, 5:00:05 PM PT</,
  );
  assert.match(
    shown,
    />CPU busy<\/td><td>2 vCPUs<\/td><td>50%<\/td><td>1\.00 vCPUs<\/td><td>Fri, Jan 1, 5:00:05 PM PT</,
  );
  const old = serverNow(live, new Date(at + FRESH_MS));
  assert.doesNotMatch(old, /PM PT/);
  assert.match(old, /Not known: the server has not been read in the last 10 s/);
  // The first reading has memory but no CPU: CPU is not known, never zero.
  assert.match(serverNow({ at, cpus: 2 }, new Date(at)), />CPU busy<\/td><td>2 vCPUs<\/td><td>–</);
});

test('a live reading never changes the record rows, so the two cannot disagree about their time', () => {
  const at = Date.parse('2027-01-02T01:00:00Z');
  const box = { units: [], checks: [], faults: { rows: {}, check: {} } };
  const live = { at, memTotal: 1, memAvailable: 0, cpus: 4, cpuPct: 99, span: 5_000 };
  const without = page({ box, meters: [], minutes: {}, shipru: {} }, new Date(at));
  const withLive = page({ box, meters: [], minutes: {}, shipru: {}, live }, new Date(at));
  const table = (html: string) => html.slice(0, html.indexOf('The server now'));
  assert.equal(table(withLive), table(without));
});

test('the Resources page refreshes every 5 s, and says so when it cannot', async (t) => {
  const server = serve(() => {}, '', { sources: {} });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const html = await (await fetch(`http://127.0.0.1:${port}/p/resources`)).text();
  assert.match(html, /},5000\)\}/);
  assert.match(html, /Resources could not refresh/);
});
