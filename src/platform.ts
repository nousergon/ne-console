/**
 * Platform: is the box healthy and does an alert reach someone. Reads the host-units table, the disk record and the
 * box's own checks; never the host itself.
 */
import { type Tile, type Tone, table, tiles, verdict } from './blocks.ts';
import { text } from './record.ts';
import type { S3 } from './s3.ts';

export const UNITS = 'ops/checks/box-units/units.json';
export const DISK = 'ops/checks/box_disk/latest.json';
/** The box's own checks, in the order the page lists them. */
export const CHECKS = ['box-units', 'box_disk', 'box_memory_headroom', 'box-size', 'alert-delivery'] as const;
/** Disk past this share of capacity needs a clean-up before it fills. */
export const DISK_LIMIT_PCT = 85;
const TOP = 8;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export type Read = { units: Json[]; unitsAt?: string; disk: Json; checks: { id: string; found: Json }[] };

async function json(s3: S3, key: string): Promise<Json> {
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
}

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { units: [], disk: {}, checks: [] };
  const [units, disk, ...checks] = await Promise.all([
    json(s3, UNITS),
    json(s3, DISK),
    ...CHECKS.map((id) => json(s3, `ops/checks/${id}/latest.json`)),
  ]);
  return {
    units: Array.isArray(units.rows) ? units.rows.map(object) : [],
    unitsAt: text(units.generated_utc),
    disk: object(disk.disk),
    checks: CHECKS.map((id, at) => ({ id, found: checks[at] ?? {} })),
  };
}

const mib = (bytes: number | undefined): string => (bytes === undefined ? '–' : `${Math.round(bytes / 1_048_576)} MiB`);
const ago = (iso: string, now: Date): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '–';
  const minutes = Math.round((now.getTime() - at.getTime()) / 60_000);
  return minutes < 120
    ? `${minutes} min ago`
    : minutes < 2880
      ? `${Math.round(minutes / 60)} h ago`
      : `${Math.round(minutes / 1440)} d ago`;
};

export function page(found: Read, components: string, now: Date): string {
  const failed = found.units.filter((row) => row.active_state === 'failed');
  const services = found.units.filter((row) => row.kind === 'service' && row.active_state === 'active');
  const cpu = services.reduce((sum, row) => sum + (num(row.avg_cpu_share_pct) ?? 0), 0);
  const memory = services.reduce((sum, row) => sum + (num(row.memory_current_bytes) ?? 0), 0);
  const used = num(found.disk.total_used_bytes);
  const capacity = num(found.disk.capacity_bytes);
  const diskPct = used !== undefined && capacity ? (100 * used) / capacity : undefined;
  const badChecks = found.checks.filter((check) => text(check.found.status) !== 'ok');
  const delivered = text(found.checks.find((check) => check.id === 'alert-delivery')?.found.status) === 'ok';
  const known = found.units.length > 0;
  const tone: Tone = !known
    ? 'unknown'
    : failed.length || !delivered || (diskPct ?? 0) > DISK_LIMIT_PCT
      ? 'bad'
      : 'good';
  const said = !known
    ? 'The box cannot be seen: its units table could not be read.'
    : [
        failed.length ? `${failed.length} of ${found.units.length} units are in a failed state` : 'no unit failed',
        diskPct === undefined ? 'disk use is not known' : `disk ${diskPct.toFixed(0)}% full`,
        delivered ? 'a test alert reached the log' : 'alerts may not reach anyone',
      ].join('; ');
  const numbers: Tile[] = [
    {
      label: 'Units failed',
      value: known ? String(failed.length) : '–',
      note: `of ${found.units.length} read ${found.unitsAt ? ago(found.unitsAt, now) : ''}`,
      tone: !known ? 'unknown' : failed.length ? 'bad' : 'good',
    },
    {
      label: 'Disk used',
      value: diskPct === undefined ? '–' : `${diskPct.toFixed(0)}%`,
      note: `limit ${DISK_LIMIT_PCT}%`,
      tone: diskPct === undefined ? 'unknown' : diskPct > DISK_LIMIT_PCT ? 'bad' : 'good',
    },
    {
      label: 'CPU used by services',
      value: `${cpu.toFixed(1)}%`,
      note: 'average since each started, all cores',
      tone: 'plain',
    },
    {
      label: 'Memory held by services',
      value: mib(memory),
      note: `${services.length} services running`,
      tone: 'plain',
    },
    {
      label: 'Alert delivery',
      value: delivered ? 'works' : 'not proven',
      note: 'a test alert is sent every 3 hours',
      tone: delivered ? 'good' : 'bad',
    },
  ];
  const broken = table(
    ['Unit', 'Failed', 'Started by'],
    [...failed]
      .sort((x, y) => text(y.changed).localeCompare(text(x.changed)))
      .map((row) => ({
        cells: [
          text(row.unit),
          text(row.changed) ? ago(text(row.changed), now) : '–',
          Array.isArray(row.started_by) ? row.started_by.map(text).join(', ') : '–',
        ],
        tone: 'bad' as const,
      })),
    'No unit failed its last run.',
  );
  const busiest = table(
    ['Service', 'CPU', 'Memory now', 'Peak', 'Restarts', 'Up since'],
    [...services]
      .sort((a, b) => (num(b.avg_cpu_share_pct) ?? 0) - (num(a.avg_cpu_share_pct) ?? 0))
      .slice(0, TOP)
      .map((row) => ({
        cells: [
          text(row.unit),
          `${(num(row.avg_cpu_share_pct) ?? 0).toFixed(1)}%`,
          mib(num(row.memory_current_bytes)),
          mib(num(row.memory_peak_bytes)),
          String(num(row.restarts) ?? '–'),
          text(row.since) ? ago(text(row.since), now) : '–',
        ],
      })),
    'No running service was read.',
  );
  const checks = table(
    ['Check', 'State', 'Ran', 'What it found'],
    found.checks.map((check) => ({
      cells: [
        text(check.found.label) || check.id,
        text(check.found.status) || 'not read',
        text(check.found.ran_at) ? ago(text(check.found.ran_at), now) : '–',
        text(check.found.summary),
      ],
      tone: text(check.found.status) === 'ok' ? ('good' as const) : ('bad' as const),
    })),
    'No check was read.',
  );
  return [
    verdict(`${said}.`, tone),
    tiles(numbers),
    `<h2>Failed units</h2>${broken}`,
    `<h2>Box checks (${found.checks.length - badChecks.length} of ${found.checks.length} ok)</h2>${checks}`,
    `<h2>Busiest services</h2>${busiest}`,
    `<h2>Components</h2>${components}`,
  ].join('');
}
