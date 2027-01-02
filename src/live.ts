/**
 * The server's memory and CPU read live from the kernel's own files, for the Resources page. The shell runs on the
 * server it reports on, so this needs no access beyond reading /proc and the cgroup folder. CPU is the server's tight
 * resource, so a reading is taken at most once every few seconds, only when a page asks, and it measures itself: one
 * that takes too long stops live reading for an hour and the page shows the 15-minute units record instead.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Requests within this of the last reading share it. */
export const EVERY_MS = 5_000;
/** A reading slower than this costs more than it is worth on a two-vCPU server. */
export const SLOW_MS = 50;
export const PAUSE_MS = 3_600_000;
/** A page uses a reading only this young; an older one is no longer "live". */
export const FRESH_MS = 10_000;
/** CPU over a longer gap than this is an old average, not now: the reading only sets a new start for the next one. */
export const SPAN_MAX_MS = 60_000;

type Log = (event: string, fields?: Record<string, unknown>) => void;

/** One sample of the kernel's counters. CPU needs two samples: it is the difference between them. */
type Sample = {
  at: number;
  busy?: number | undefined;
  total?: number | undefined;
  cpus?: number | undefined;
  memTotal?: number | undefined;
  memAvailable?: number | undefined;
  units: Map<string, { memory?: number; usage?: number }>;
  files: number;
};

export type Unit = { unit: string; memory?: number; cpuPct?: number };
export type Live = {
  at: number;
  memTotal?: number | undefined;
  memAvailable?: number | undefined;
  cpus?: number | undefined;
  /** Server CPU busy over `span`, in percent of all CPUs; unknown on the first reading. */
  cpuPct?: number | undefined;
  span?: number | undefined;
  units: Unit[];
};

const number = (value: string | undefined): number | undefined => {
  const parsed = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isFinite(parsed) ? parsed : undefined;
};

async function sample(root: string, at: number): Promise<Sample> {
  let files = 0;
  const read = async (path: string): Promise<string | undefined> => {
    try {
      const body = await readFile(join(root, path), 'utf8');
      files += 1;
      return body;
    } catch {
      return undefined;
    }
  };
  const [meminfo, stat] = await Promise.all([read('proc/meminfo'), read('proc/stat')]);
  const kib = (key: string) => {
    const kb = number(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(meminfo ?? '')?.[1]);
    return kb === undefined ? undefined : kb * 1024;
  };
  const lines = (stat ?? '').split('\n');
  const fields =
    lines
      .find((line) => /^cpu\s/.test(line))
      ?.trim()
      .split(/\s+/)
      .slice(1)
      .map(Number) ?? [];
  const counted = fields.length >= 4 && fields.every(Number.isFinite);
  // idle and iowait are the 4th and 5th fields; guest time is already inside user and nice, so only the first 8 count.
  const total = counted ? fields.slice(0, 8).reduce((sum, one) => sum + one, 0) : undefined;
  const idle = counted ? (fields[3] ?? 0) + (fields[4] ?? 0) : undefined;
  const cpus = lines.filter((line) => /^cpu\d+\s/.test(line)).length || undefined;
  const units = new Map<string, { memory?: number; usage?: number }>();
  // Every service under system.slice, including instances systemd puts in a nested slice (system-getty.slice/getty@tty1.service).
  const services = async (slice: string): Promise<string[]> => {
    const names = await readdir(join(root, slice)).catch(() => [] as string[]);
    const nested = await Promise.all(
      names.filter((name) => name.endsWith('.slice')).map((name) => services(join(slice, name))),
    );
    return [...names.filter((name) => name.endsWith('.service')).map((name) => join(slice, name)), ...nested.flat()];
  };
  const paths = await services('sys/fs/cgroup/system.slice');
  await Promise.all(
    paths.map(async (path) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      const [memory, cpu] = await Promise.all([read(join(path, 'memory.current')), read(join(path, 'cpu.stat'))]);
      const usage = number(/^usage_usec (\d+)/m.exec(cpu ?? '')?.[1]);
      const held = number(memory);
      units.set(name, { ...(held === undefined ? {} : { memory: held }), ...(usage === undefined ? {} : { usage }) });
    }),
  );
  return {
    at,
    ...(total === undefined || idle === undefined ? {} : { total, busy: total - idle }),
    ...(cpus === undefined ? {} : { cpus }),
    ...(kib('MemTotal') === undefined ? {} : { memTotal: kib('MemTotal') }),
    ...(kib('MemAvailable') === undefined ? {} : { memAvailable: kib('MemAvailable') }),
    units,
    files,
  };
}

/** What two samples say: memory from the newer, CPU from the difference. A unit absent from either has no CPU figure. */
export function difference(before: Sample | undefined, after: Sample): Live {
  const gap = before ? after.at - before.at : undefined;
  const span = gap !== undefined && gap <= SPAN_MAX_MS ? gap : undefined;
  const start = span === undefined ? undefined : before;
  const ticks = start?.total !== undefined && after.total !== undefined ? after.total - start.total : undefined;
  const busy = start?.busy !== undefined && after.busy !== undefined ? after.busy - start.busy : undefined;
  const cpuPct = ticks && busy !== undefined && ticks > 0 ? (100 * busy) / ticks : undefined;
  const units = [...after.units].map(([unit, now]): Unit => {
    const then = start?.units.get(unit);
    const used =
      span && span > 0 && after.cpus && then?.usage !== undefined && now.usage !== undefined
        ? (100 * (now.usage - then.usage)) / (span * 1000) / after.cpus
        : undefined;
    return {
      unit,
      ...(now.memory === undefined ? {} : { memory: now.memory }),
      ...(used === undefined || used < 0 ? {} : { cpuPct: used }),
    };
  });
  return {
    at: after.at,
    ...(after.memTotal === undefined ? {} : { memTotal: after.memTotal }),
    ...(after.memAvailable === undefined ? {} : { memAvailable: after.memAvailable }),
    ...(after.cpus === undefined ? {} : { cpus: after.cpus }),
    ...(cpuPct === undefined ? {} : { cpuPct, span }),
    units,
  };
}

/**
 * One reader per process: each call returns the newest reading, taking a new one only when the last is older than
 * EVERY_MS. Calls that arrive while a reading is under way share it. Undefined while live reading is paused.
 */
export function reader(log: Log, root = '/', now = Date.now, timer = () => performance.now()) {
  let previous: Sample | undefined;
  let last: Live | undefined;
  let pending: Promise<Live | undefined> | undefined;
  let paused = 0;
  const take = async (at: number): Promise<Live | undefined> => {
    const start = timer();
    const found = await sample(root, at);
    const took = timer() - start;
    const slow = took > SLOW_MS;
    log('live reading', { took_ms: Math.round(took), files: found.files, slow });
    if (slow) {
      paused = at + PAUSE_MS;
      previous = undefined;
      last = undefined;
      log('live reading paused', { until: new Date(paused).toISOString(), took_ms: Math.round(took) });
      return undefined;
    }
    last = difference(previous, found);
    previous = found;
    return last;
  };
  return (): Promise<Live | undefined> => {
    const at = now();
    if (at < paused) return Promise.resolve(undefined);
    if (last && at - last.at < EVERY_MS) return Promise.resolve(last);
    pending ??= take(at).finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
