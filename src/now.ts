/**
 * The Now page: who is working, idle or not responding, read on each load from the records the runners write to
 * S3. State comes from the program that runs each worker, never from an agent's report on itself. A record that is
 * missing, unreadable or late reads Unknown or Not responding, never Idle. Nothing here touches the database.
 */
import type { S3 } from './s3.ts';

export type State = 'Working' | 'Idle' | 'Not responding' | 'Unknown';
export type Line = {
  runner: string;
  state: State;
  item?: string | undefined;
  model?: string | undefined;
  step?: string | undefined;
  since?: Date | undefined;
  note?: string | undefined;
};
export type Sources = { praxisRuns?: string; shipru?: string };

/** Praxis's lease: a run still working this long after its last record is stuck. */
export const PRAXIS_LEASE_MS = 8_460_000;
/** Shipru writes every 5 minutes; three missed reports is not responding. */
export const SHIPRU_LATE_MS = 15 * 60_000;
const READS_AT_ONCE = 16;

type Run = {
  status?: unknown;
  issue_ref?: unknown;
  model?: unknown;
  step?: unknown;
  started_at?: unknown;
  at?: unknown;
};
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const time = (value: unknown): Date | undefined => {
  const parsed = typeof value === 'string' ? new Date(value) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
};

async function readAll(s3: S3, keys: string[]): Promise<{ found: unknown[]; failed: number }> {
  const found: unknown[] = [];
  let failed = 0;
  for (let start = 0; start < keys.length; start += READS_AT_ONCE) {
    const batch = await Promise.allSettled(keys.slice(start, start + READS_AT_ONCE).map((key) => s3.get(key)));
    for (const one of batch) {
      if (one.status === 'rejected') failed += 1;
      else {
        try {
          found.push(JSON.parse(one.value));
        } catch {
          failed += 1;
        }
      }
    }
  }
  return { found, failed };
}

/** Praxis: one line per run still working, or one Idle line with the last item it finished. */
export async function praxis(s3: S3, prefix: string, now: Date): Promise<Line[]> {
  const days = [now, new Date(now.getTime() - 86_400_000)].map((day) => day.toISOString().slice(0, 10));
  let keys: string[];
  try {
    keys = (await Promise.all(days.map((day) => s3.list(`${prefix}${day}/praxis/`)))).flat().map((one) => one.key);
  } catch {
    return [{ runner: 'Praxis', state: 'Unknown', note: 'Its run records could not be listed.' }];
  }
  const { found, failed } = await readAll(s3, keys);
  const runs = found.filter((run): run is Run => typeof run === 'object' && run !== null);
  const note = failed ? `${failed} run records could not be read.` : undefined;
  // A later run of the same item replaces an earlier one that never wrote its end.
  const newest = new Map<string, number>();
  for (const run of runs) {
    const item = text(run.issue_ref);
    const started = time(run.started_at)?.getTime() ?? 0;
    if (item && started > (newest.get(item) ?? 0)) newest.set(item, started);
  }
  const lines: Line[] = runs
    .filter((run) => run.status === 'working')
    .filter((run) => (time(run.started_at)?.getTime() ?? 0) >= (newest.get(text(run.issue_ref) ?? '') ?? 0))
    .map((run) => {
      const last = time(run.at);
      const late = last === undefined || now.getTime() - last.getTime() > PRAXIS_LEASE_MS;
      return {
        runner: 'Praxis',
        state: late ? 'Not responding' : 'Working',
        item: text(run.issue_ref),
        model: text(run.model),
        step: text(run.step),
        since: time(run.started_at),
        note: late ? `No word since ${last?.toISOString() ?? 'its start'}; its lease has run out.` : note,
      } satisfies Line;
    })
    .sort((a, b) => a.state.localeCompare(b.state) || (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0));
  if (lines.some((line) => line.state === 'Working')) return lines;
  const ended = runs
    .filter((run) => run.status === 'ended' && time(run.at))
    .sort((a, b) => (time(b.at)?.getTime() ?? 0) - (time(a.at)?.getTime() ?? 0))[0];
  const idle: Line = ended
    ? {
        runner: 'Praxis',
        state: 'Idle',
        item: text(ended.issue_ref),
        since: time(ended.at),
        note: note ?? 'Last finished item shown.',
      }
    : { runner: 'Praxis', state: 'Unknown', note: note ?? 'No run records in the last two days.' };
  return [...lines, idle];
}

type Report = { ran_at?: unknown; rows?: unknown };
type Row = {
  table?: unknown;
  item?: unknown;
  stage?: unknown;
  writer?: unknown;
  taken?: unknown;
  ended?: unknown;
  worker?: unknown;
};

/** Shipru: its 5-minute report. Late, or a worker sentence other than "ok", reads Not responding. */
export async function shipru(s3: S3, key: string, now: Date): Promise<Line[]> {
  let report: Report;
  try {
    report = JSON.parse(await s3.get(key)) as Report;
  } catch {
    return [{ runner: 'Shipru', state: 'Unknown', note: 'Its report could not be read.' }];
  }
  const ran = time(report.ran_at);
  if (ran === undefined || now.getTime() - ran.getTime() > SHIPRU_LATE_MS)
    return [{ runner: 'Shipru', state: 'Not responding', note: `Last report ${ran?.toISOString() ?? 'unknown'}.` }];
  const rows = (Array.isArray(report.rows) ? report.rows : []).filter(
    (row): row is Row => typeof row === 'object' && row !== null,
  );
  const worker = rows.find((row) => row.table === 'feed')?.worker;
  if (worker !== 'ok')
    return [
      { runner: 'Shipru', state: 'Not responding', note: text(worker) ?? 'Its report does not say whether it runs.' },
    ];
  const issues = rows.filter((row) => row.table === 'issue');
  const working = issues
    .filter((row) => row.ended === null)
    .map(
      (row) =>
        ({
          runner: 'Shipru',
          state: 'Working',
          item: text(row.item),
          model: text(row.writer),
          step: text(row.stage),
          since: time(row.taken),
        }) satisfies Line,
    );
  if (working.length) return working;
  const last = issues
    .filter((row) => time(row.ended))
    .sort((a, b) => (time(b.ended)?.getTime() ?? 0) - (time(a.ended)?.getTime() ?? 0))[0];
  return [
    {
      runner: 'Shipru',
      state: 'Idle',
      item: text(last?.item),
      since: time(last?.ended),
      note: last ? 'Last finished item shown.' : 'Nothing finished in its report.',
    } satisfies Line,
  ];
}

/** Every configured runner's lines. A runner with no configured source is left off, not shown as idle. */
export async function lines(s3: S3 | undefined, sources: Sources, now: Date): Promise<Line[]> {
  if (s3 === undefined) return [{ runner: 'All', state: 'Unknown', note: 'The page has no record store configured.' }];
  const parts = await Promise.all([
    sources.praxisRuns === undefined ? [] : praxis(s3, sources.praxisRuns, now),
    sources.shipru === undefined ? [] : shipru(s3, sources.shipru, now),
  ]);
  return parts.flat();
}

const html = (value: string): string => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const COLOR: Record<State, string> = {
  Working: '#d7f5dd',
  Idle: '#e3ebff',
  'Not responding': '#fdd8d8',
  Unknown: '#fde9c8',
};

/** The table the page shows and replaces once a minute. Every value is escaped: records come from other programs. */
export function table(found: Line[], now: Date): string {
  const minutes = (since?: Date): string =>
    since ? `${Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000))} min` : '';
  const rows = found
    .map(
      (line) =>
        `<tr><td>${html(line.runner)}</td><td style="background:${COLOR[line.state]}">${html(line.state)}</td><td>${html(line.item ?? '')}</td><td>${html(line.model ?? '')}</td><td>${html(line.step ?? '')}</td><td>${html(line.since?.toISOString().replace('T', ' ').slice(0, 16) ?? '')}</td><td>${minutes(line.since)}</td><td>${html(line.note ?? '')}</td></tr>`,
    )
    .join('');
  return `<p class="as-of">Read ${html(now.toISOString().replace('T', ' ').slice(0, 19))} UTC</p><table><thead><tr><th>Runner</th><th>State</th><th>Item</th><th>Model</th><th>Step</th><th>Since (UTC)</th><th>For</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table>`;
}
