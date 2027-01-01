/**
 * Platform: is the box healthy and does an alert reach someone. Reads the host-units table and the box's own checks,
 * whose daily size check carries the root disk's use; never the host itself.
 */
import { ago, checks as checkTable, type Tile, type Tone, table, top, worst } from './blocks.ts';
import { ROWS as FAULTS, CHECK as FAULTS_CHECK, type Faults, block as faultBlock, MESSAGES } from './faults.ts';
import { type Read as Issues, issueLedger, LEDGER, PLAN } from './plan.ts';
import {
  DAILY_MAX_MS,
  fresh,
  instant,
  type Json,
  json,
  list,
  num,
  object,
  sameRun,
  stale,
  text,
  verdictOf,
} from './record.ts';
import type { S3 } from './s3.ts';

export const UNITS = 'ops/checks/box-units/units.json';
/** The box's own checks, in the order the page lists them. */
export const CHECKS = ['box-units', 'box-size', 'alert-delivery'] as const;
const TOP = 8;
const UNITS_MAX_MS = 45 * 60_000;
const INACTIVE_DAYS = 7;

export type Read = {
  units: Json[];
  unitsAt?: string;
  checks: { id: string; found: Json }[];
  faults: Faults;
  issues?: Issues;
};

export async function read(s3: S3 | undefined, shared = readShared(s3)): Promise<Read> {
  const [found, messages] = await Promise.all([shared, json(s3, MESSAGES)]);
  return { ...found, faults: { ...found.faults, messages } };
}

export async function readShared(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { units: [], checks: [], faults: { rows: {}, check: {} } };
  const [units, faultRows, faultCheck, ledger, plan, ...checks] = await Promise.all([
    json(s3, UNITS),
    json(s3, FAULTS),
    json(s3, FAULTS_CHECK),
    json(s3, LEDGER),
    json(s3, PLAN),
    ...CHECKS.map((id) => json(s3, `ops/checks/${id}/latest.json`)),
  ]);
  return {
    units: Array.isArray(units.rows) ? units.rows.map(object) : [],
    unitsAt: text(units.generated_utc),
    checks: CHECKS.map((id, at) => ({ id, found: checks[at] ?? {} })),
    faults: { rows: faultRows, check: faultCheck },
    issues: { ledger, plan },
  };
}

// Unit dates can also be bare days or UTC timestamps without seconds.
function unitTime(value: unknown): number | undefined {
  if (typeof value === 'string') {
    if (value.length === 10) return instant(`${value}T00:00:00Z`);
    if (value.length === 17 && value.endsWith('Z')) return instant(`${value.slice(0, -1)}:00Z`);
  }
  return instant(value);
}

function notRun(units: Json[], generated: string | undefined): string {
  const at = unitTime(generated);
  if (at === undefined) return '<p>Candidates are not known because the units table is unavailable or incomplete.</p>';
  const candidates: { row: Json; last: number }[] = [];
  let unread = 0;
  for (const row of units) {
    if (row.kind !== 'timer' && row.kind !== 'service') continue;
    if (row.enabled_state !== 'enabled') continue;
    if (row.started_by !== '' && !(Array.isArray(row.started_by) && row.started_by.length === 0)) continue;
    let last = -Infinity;
    for (const date of [row.last_trigger, row.changed]) {
      if (date === null || date === undefined || date === '') continue;
      last = Math.max(last, unitTime(date) ?? NaN);
    }
    if (Number.isNaN(last)) unread++;
    else if (at - last > INACTIVE_DAYS * 86_400_000) candidates.push({ row, last });
  }
  const note = unread ? ` Left out ${unread} with unreadable dates.` : '';
  return (
    `<p class="note">These are candidates for removal, not faults.${note}</p>` +
    table(
      ['Unit', 'Kind', 'Last run'],
      candidates
        .sort((a, b) => a.last - b.last)
        .map(({ row, last }) => ({
          cells: [
            text(row.unit),
            text(row.kind),
            last === -Infinity ? 'never' : new Date(last).toISOString().slice(0, 10),
          ],
        })),
      'None',
    )
  );
}

const mib = (bytes: number | undefined): string => (bytes === undefined ? '–' : `${Math.round(bytes / 1_048_576)} MiB`);
export function page(found: Read, components: string, now: Date, changes = ''): string {
  // The units table is written every 15 minutes; past 45 it is out of date, the box can't be seen and none of its
  // rows is used.
  const unitsStale = stale({ generated_utc: found.unitsAt }, now, UNITS_MAX_MS, 'units table');
  // The units check says whether the scan read every unit; a partial scan is not a complete one, so its rows are not
  // used either.
  // The verdict must be the same run's: the collector writes the rows, then that run's verdict, a moment apart. Rows
  // newer than the verdict are a later run that has not judged itself yet, and the verdict must have counted exactly
  // the rows on hand ("N units read"); otherwise the rows are not used.
  const scanCheck = found.checks.find((check) => check.id === 'box-units')?.found ?? {};
  const counted = Number(/(\d+) units read/.exec(text(scanCheck.summary))?.[1]);
  const paired = sameRun(found.unitsAt, scanCheck.ran_at) && counted === found.units.length;
  // A scan that read every unit and found something says attention: its rows are complete and used, while its finding
  // still counts against the box below. Only a scan that is unknown, failed or out of date leaves the rows unused.
  const scan = paired ? verdictOf(scanCheck, now) : 'unknown';
  const complete = scan !== 'unknown' && ['ok', 'attention'].includes(text(scanCheck.status));
  const known = found.units.length > 0 && unitsStale === undefined && complete;
  const units = known ? found.units : [];
  const failed = units.filter((row) => row.active_state === 'failed');
  const services = units.filter((row) => row.kind === 'service' && row.active_state === 'active');
  // A counter the collector could not read is null: it is counted as missing, never as zero.
  const total = (field: string): { sum: number; missing: number } => {
    const read = services.map((row) => num(row[field]));
    const known = read.filter((value): value is number => value !== undefined);
    return { sum: known.reduce((sum, value) => sum + value, 0), missing: read.length - known.length };
  };
  const cpu = total('avg_cpu_share_pct');
  const memory = total('memory_current_bytes');
  // The size check's newest row: the root disk's use, judged by the record's own valid-until.
  const size = found.checks.find((check) => check.id === 'box-size')?.found ?? {};
  // Written once a day, so the figure says its day: the alarms read the disk every few minutes and may be ahead of it.
  const sizeRow = object(list(fresh(size, now, DAILY_MAX_MS, 'box size check', { rows: 'list' }).value.rows).at(-1));
  const diskPct = num(sizeRow.disk_used_percent);
  const diskDay = text(sizeRow.day) || 'an unknown day';
  const badChecks = found.checks.filter((check) => verdictOf(check.found, now) !== 'ok');
  const delivery = verdictOf(found.checks.find((check) => check.id === 'alert-delivery')?.found ?? {}, now);
  const delivered = delivery === 'ok';
  // Every signal is judged on its own, and every box check counts: one that is not ok is never hidden by another
  // that can't be told.
  const { plan, ledger } = issueLedger(found.issues, now);
  const items =
    (ledger.value.status === 'ok' || ledger.value.status === 'attention') &&
    [plan.value.generated_utc, ledger.value.ran_at].every((at) => (instant(at) ?? Infinity) <= now.getTime()) &&
    sameRun(plan.value.generated_utc, ledger.value.ran_at)
      ? list(plan.value.rows)
      : undefined;
  const faults = faultBlock(found.faults, now, items);
  const tone: Tone = worst(
    faults.tone,
    !known ? 'unknown' : failed.length ? 'bad' : 'good',
    diskPct === undefined ? 'unknown' : 'good',
    ...found.checks.map((check): Tone => {
      const said = verdictOf(check.found, now);
      return said === 'ok' ? 'good' : said;
    }),
  );
  const badNames = found.checks
    .filter(
      (check) => check.id !== 'alert-delivery' && check.id !== 'box-units' && verdictOf(check.found, now) === 'bad',
    )
    .map((check) => text(check.found.label) || check.id);
  const said = [
    !known
      ? (
          unitsStale ??
          (found.units.length === 0
            ? 'The box cannot be seen: its units table could not be read.'
            : 'The box cannot be fully seen: its units scan did not read every unit, so which units failed is not known.')
        ).replace(/\.$/, '')
      : failed.length
        ? `${failed.length} of ${found.units.length} units are in a failed state`
        : 'no unit failed',
    diskPct === undefined ? 'disk use is not known' : `disk ${diskPct.toFixed(1)}% full on ${diskDay}`,
    delivered
      ? 'a test alert reached the log'
      : delivery === 'unknown'
        ? 'whether alerts reach anyone is not known'
        : 'alerts may not reach anyone',
    ...(badNames.length ? [`not ok: ${badNames.join(', ')}`] : []),
    faults.said,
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
      value: diskPct === undefined ? '–' : `${diskPct.toFixed(1)}%`,
      // The box's own disk alarms judge the disk, and a firing one is an open fault on this page: a limit kept here
      // too would be a second home that can disagree with them.
      note: `on ${diskDay}; judged by the box disk alarms, and a firing one is listed under open faults`,
      tone: diskPct === undefined ? 'unknown' : 'plain',
    },
    {
      label: 'CPU used by services',
      value: known && services.length > cpu.missing ? `${cpu.sum.toFixed(1)}%` : '–',
      note: `average since each started, all cores${cpu.missing ? `; ${cpu.missing} services without a reading` : ''}`,
      tone: known ? 'plain' : 'unknown',
    },
    {
      label: 'Memory held by services',
      value: known && services.length > memory.missing ? mib(memory.sum) : '–',
      note: known
        ? `${services.length} services running${memory.missing ? `, ${memory.missing} without a reading` : ''}`
        : 'the units table is not current or complete',
      tone: known ? 'plain' : 'unknown',
    },
    {
      label: 'Alert delivery',
      value: delivered ? 'works' : delivery === 'unknown' ? 'not known' : 'not proven',
      note: 'a test alert is sent every 3 hours',
      tone: delivered ? 'good' : delivery === 'unknown' ? 'unknown' : 'bad',
    },
  ];
  const broken = table(
    ['Unit', 'Failed', 'Started by', 'Next step'],
    [...failed]
      .sort((x, y) => text(y.changed).localeCompare(text(x.changed)))
      .map((row) => ({
        cells: [
          text(row.unit),
          text(row.changed) ? ago(text(row.changed), now) : '–',
          Array.isArray(row.started_by) ? row.started_by.map(text).join(', ') : '–',
          'The owner of the unit reads its log on the box and fixes it; it leaves this list at its next good run.',
        ],
        tone: 'bad' as const,
      })),
    known ? 'No unit failed its last run.' : 'The units table is not current, so failed units are not known.',
  );
  const busiest = table(
    ['Service', 'CPU', 'Memory now', 'Peak', 'Restarts', 'Up since'],
    [...services]
      .sort((a, b) => (num(b.avg_cpu_share_pct) ?? -1) - (num(a.avg_cpu_share_pct) ?? -1))
      .slice(0, TOP)
      .map((row) => ({
        cells: [
          text(row.unit),
          num(row.avg_cpu_share_pct) === undefined ? '–' : `${num(row.avg_cpu_share_pct)?.toFixed(1)}%`,
          mib(num(row.memory_current_bytes)),
          mib(num(row.memory_peak_bytes)),
          String(num(row.restarts) ?? '–'),
          text(row.since) ? ago(text(row.since), now) : '–',
        ],
      })),
    known ? 'No running service was read.' : 'The units table is not current.',
  );
  const checks = checkTable(found.checks, now);
  return [
    top(`${said}.`, tone, numbers),
    '<p class="note">The server the fleet runs on: its failed services, its open faults and what happens next with each, its own checks, and which services use the most CPU and memory. A unit is one service or timer on the server.</p>',
    `<h2>Failed units</h2>${broken}`,
    `<h2>Open faults, by treatment and age</h2>${faults.html}`,
    `<h2>Box checks (${found.checks.length - badChecks.length} of ${found.checks.length} ok)</h2>${checks}`,
    `<h2>Busiest services</h2>${busiest}`,
    `<h2>Not run in ${INACTIVE_DAYS} days</h2>${notRun(units, known ? found.unitsAt : undefined)}`,
    components,
    changes,
  ].join('');
}
