import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FRESH_MS, PAUSE_MS, reader } from '../src/live.ts';
import { serve } from '../src/main.ts';
import { page } from '../src/resources.ts';

/** A fixture server: 2 CPUs, 8 GiB with 2 GiB free, one service with a CPU counter. */
function server(usage: number, busy: number) {
  const root = mkdtempSync(join(tmpdir(), 'live-'));
  write(root, usage, busy);
  return root;
}
function write(root: string, usage: number, busy: number) {
  mkdirSync(join(root, 'proc'), { recursive: true });
  writeFileSync(join(root, 'proc/meminfo'), 'MemTotal:        8388608 kB\nMemAvailable:    2097152 kB\n');
  writeFileSync(join(root, 'proc/stat'), `cpu  ${busy} 0 0 ${busy + 800} 0 0 0 0 0 0\ncpu0 1 0 0 1\ncpu1 1 0 0 1\n`);
  const unit = join(root, 'sys/fs/cgroup/system.slice/a.service');
  mkdirSync(unit, { recursive: true });
  writeFileSync(join(unit, 'memory.current'), String(300 * 1_048_576));
  writeFileSync(join(unit, 'cpu.stat'), `usage_usec ${usage}\nuser_usec 1\n`);
}

test('a service that used 2.5 s of CPU in 5 s on 2 CPUs reads 25%, from the difference of two readings', async () => {
  const root = server(1_000_000, 100);
  let at = 0;
  const read = reader(
    () => {},
    root,
    () => at,
    () => 0,
  );
  const first = await read();
  assert.equal(first?.units[0]?.cpuPct, undefined);
  write(root, 3_500_000, 600);
  at = 5_000;
  const second = await read();
  assert.equal(second?.units[0]?.cpuPct, 25);
  assert.equal(second?.cpuPct, 50);
  assert.equal(second?.memTotal, 8 * 1_073_741_824);
});

test('ten requests in 3 s share one reading, so the server is read once', async () => {
  const lines: string[] = [];
  let at = 0;
  const read = reader(
    (event) => lines.push(event),
    server(1, 1),
    () => at,
    () => 0,
  );
  await Promise.all(Array.from({ length: 5 }, () => read()));
  for (; at < 3_000; at += 600) await read();
  assert.deepEqual(lines, ['live reading']);
});

test('a reading slower than 50 ms stops live reading for an hour, and the page falls back to the record', async () => {
  const lines: string[] = [];
  let at = 0;
  let clock = 0;
  const read = reader(
    (event) => lines.push(event),
    server(1, 1),
    () => at,
    () => (clock += 80),
  );
  assert.equal(await read(), undefined);
  assert.deepEqual(lines, ['live reading', 'live reading paused']);
  at = PAUSE_MS - 1;
  assert.equal(await read(), undefined);
  assert.equal(lines.length, 2);
});

test('the page shows a live reading only while it is young, and says which it shows', async () => {
  const root = server(1_000_000, 100);
  let at = Date.parse('2027-01-02T01:00:00Z');
  const read = reader(
    () => {},
    root,
    () => at,
    () => 0,
  );
  await read();
  write(root, 3_500_000, 600);
  at += 5_000;
  const live = await read();
  const box = { units: [], checks: [], faults: { rows: {}, check: {} } };
  const shown = page({ box, meters: [], minutes: {}, shipru: {}, live }, new Date(at));
  assert.match(shown, />Server CPU<\/td><td>2 vCPUs<\/td><td>50%<\/td>/);
  assert.match(shown, /at least|300 MiB by services/);
  assert.match(shown, /<td>Fri, Jan 1, 5:00:05 PM PT<\/td>/);
  const old = page({ box, meters: [], minutes: {}, shipru: {}, live }, new Date(at + FRESH_MS));
  assert.doesNotMatch(old, /:05 PM PT</);
  assert.match(old, /Server memory and CPU are from the units record/);
});

test('CPU after a gap longer than a minute is an old average, so it is not shown as now', async () => {
  const root = server(1_000_000, 100);
  let at = 0;
  const read = reader(
    () => {},
    root,
    () => at,
    () => 0,
  );
  await read();
  write(root, 3_500_000, 600);
  at = 120_000;
  const late = await read();
  assert.equal(late?.cpuPct, undefined);
  assert.equal(late?.units[0]?.cpuPct, undefined);
});

test('a live reading missing a service counter leaves memory to the record, and the page says which figure is live', () => {
  const at = Date.parse('2027-01-02T01:00:00Z');
  const live = {
    at,
    memTotal: 8 * 1_073_741_824,
    memAvailable: 2 * 1_073_741_824,
    cpus: 2,
    cpuPct: 40,
    span: 5_000,
    units: [{ unit: 'a.service', memory: 1 }, { unit: 'b.service' }],
  };
  const box = { units: [], checks: [], faults: { rows: {}, check: {} } };
  const shown = page({ box, meters: [], minutes: {}, shipru: {}, live }, new Date(at + 1_000));
  assert.match(shown, /Server memory is from the units record[^<]*; server CPU is read from the server itself/);
  assert.doesNotMatch(shown, />Server memory<\/td>(<td>[^<]*<\/td>){3}<td>[^<]*:00 PM PT</);
});

test('the Resources page refreshes every 5 s, and shows a problem instead of old live figures when it cannot', async (t) => {
  const server = serve(() => {}, '', { sources: {} });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const html = await (await fetch(`http://127.0.0.1:${port}/p/resources`)).text();
  assert.match(html, /},5000\)\}/);
  assert.match(html, /Resources could not refresh/);
});

test('a service in a nested slice is read too, so the live memory sum is not missing instances', async () => {
  const root = server(1, 1);
  const getty = join(root, 'sys/fs/cgroup/system.slice/system-getty.slice/getty@tty1.service');
  mkdirSync(getty, { recursive: true });
  writeFileSync(join(getty, 'memory.current'), '4096');
  const read = reader(
    () => {},
    root,
    () => 0,
    () => 0,
  );
  const units = (await read())?.units ?? [];
  assert.deepEqual(units.map((one) => one.unit).sort(), ['a.service', 'getty@tty1.service']);
});

test('the record CPU row keeps the record count of CPUs when the live reading has no CPU figure', () => {
  const at = Date.parse('2027-01-02T01:00:00Z');
  const box = {
    units: [{ unit: 'a.service', kind: 'service', active_state: 'active' }],
    checks: [
      {
        id: 'box-units',
        found: { status: 'ok', ran_at: new Date(at - 60_000).toISOString(), summary: '1 units read' },
      },
    ],
    faults: { rows: {}, check: {} },
    unitsAt: new Date(at - 60_000).toISOString(),
    host: { vcpus: 2, load_1m: 1 },
  };
  const live = { at, cpus: 4, units: [] };
  const shown = page({ box, meters: [], minutes: {}, shipru: {}, live } as never, new Date(at + 1_000));
  assert.match(shown, />Server CPU<\/td><td>2 vCPUs<\/td><td>50% \(load 1\.00\)</);
});
