/**
 * The Now page: who is working, idle or not responding, read on each load from the records the runners write to
 * S3. State comes from the program that runs each worker, never from an agent's report on itself. A record that is
 * missing, unreadable or late reads Unknown or Not responding, never Idle. Nothing here touches the database.
 */
import { html } from './page.ts';
import { clock } from './record.ts';
import type { S3 } from './s3.ts';

export type State = 'Working' | 'Stuck' | 'Idle' | 'Not responding' | 'Unknown';
export type Line = {
  runner: string;
  state: State;
  item?: string | undefined;
  model?: string | undefined;
  step?: string | undefined;
  since?: Date | undefined;
  /** When the run last reported, where its record says. */
  heard?: Date | undefined;
  note?: string | undefined;
};
export type Sources = { praxisRuns?: string; shipru?: string };

/** Praxis's lease: a run still working this long after its last record is stuck. */
export const PRAXIS_LEASE_MS = 8_460_000;
/**
 * A Shipru issue that has not left its step for this long is stuck, not working: the same lease Praxis gives a run,
 * since no Shipru step has a measured limit of its own yet.
 */
export const SHIPRU_STEP_MS = PRAXIS_LEASE_MS;
/** A Shipru issue whose last tries all ended on the same trouble this many times is stuck, however recent. */
export const SHIPRU_FAILED_TRIES = 3;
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

async function readAll(s3: S3, keys: string[]): Promise<{ found: { key: string; value: unknown }[]; failed: number }> {
  const found: { key: string; value: unknown }[] = [];
  let failed = 0;
  for (let start = 0; start < keys.length; start += READS_AT_ONCE) {
    const slice = keys.slice(start, start + READS_AT_ONCE);
    const batch = await Promise.allSettled(slice.map((key) => s3.get(key)));
    batch.forEach((one, index) => {
      if (one.status === 'rejected') failed += 1;
      else {
        try {
          found.push({ key: slice[index] as string, value: JSON.parse(one.value) });
        } catch {
          failed += 1;
        }
      }
    });
  }
  return { found, failed };
}

/** What was read, before it is judged: a read can be shared, a judgement is made at the moment it is shown. */
export type Read = {
  configured: boolean;
  praxis?: { listed: false } | { listed: true; runs: { key: string; run: Run }[]; failed: number };
  shipru?: { report?: Report };
};

/** Read every configured runner's records. */
export async function read(s3: S3 | undefined, sources: Sources, now: Date): Promise<Read> {
  if (s3 === undefined) return { configured: false };
  const result: Read = { configured: true };
  await Promise.all([
    (async () => {
      if (sources.praxisRuns === undefined) return;
      const prefix = sources.praxisRuns;
      const days = [now, new Date(now.getTime() - 86_400_000)].map((day) => day.toISOString().slice(0, 10));
      let keys: string[];
      try {
        keys = (await Promise.all(days.map((day) => s3.list(`${prefix}${day}/praxis/`)))).flat().map((one) => one.key);
      } catch {
        result.praxis = { listed: false };
        return;
      }
      const { found, failed } = await readAll(s3, keys);
      const runs = found
        .filter((one): one is { key: string; value: Run } => typeof one.value === 'object' && one.value !== null)
        .map((one) => ({ key: one.key, run: one.value }));
      result.praxis = { listed: true, runs, failed };
    })(),
    (async () => {
      if (sources.shipru === undefined) return;
      try {
        result.shipru = { report: JSON.parse(await s3.get(sources.shipru)) as Report };
      } catch {
        result.shipru = {};
      }
    })(),
  ]);
  return result;
}

/** A run's id is the folder its record sits in; a run that crosses midnight has a record under each day. */
const session = (key: string): string => key.split('/').slice(-2, -1)[0] ?? key;

/** Praxis: one line per run still working, or one Idle line with the last item it finished. */
export function praxis(found: NonNullable<Read['praxis']>, now: Date): Line[] {
  if (!found.listed) return [{ runner: 'Praxis', state: 'Unknown', note: 'Its run records could not be listed.' }];
  // Each run's newest record is its state.
  const latest = new Map<string, Run>();
  for (const { key, run } of found.runs) {
    const id = session(key);
    const before = latest.get(id);
    if (before === undefined || (time(run.at)?.getTime() ?? 0) > (time(before.at)?.getTime() ?? 0)) latest.set(id, run);
  }
  const runs = [...latest.values()];
  const note = found.failed ? `${found.failed} run records could not be read.` : undefined;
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
        heard: last,
        note: late ? `No word since ${last ? clock(last) : 'its start'}; its lease has run out.` : note,
      } satisfies Line;
    })
    .sort((a, b) => a.state.localeCompare(b.state) || (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0));
  if (lines.some((line) => line.state === 'Working')) return lines;
  // With records missing, the newest end read may not be the newest there is: that is not Idle.
  if (note) return [...lines, { runner: 'Praxis', state: 'Unknown', note }];
  const ended = runs
    .filter((run) => run.status === 'ended' && time(run.at))
    .sort((a, b) => (time(b.at)?.getTime() ?? 0) - (time(a.at)?.getTime() ?? 0))[0];
  const idle: Line = ended
    ? {
        runner: 'Praxis',
        state: 'Idle',
        item: text(ended.issue_ref),
        since: time(ended.at),
        note: 'Last finished item shown.',
      }
    : { runner: 'Praxis', state: 'Unknown', note: 'No run records in the last two days.' };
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
  trouble?: unknown;
  tries?: unknown;
  stage_minutes?: unknown;
};

/** Shipru: its 5-minute report. Late, or a worker sentence other than "ok", reads Not responding. */
export function shipru(found: NonNullable<Read['shipru']>, now: Date): Line[] {
  const report = found.report;
  if (report === undefined || typeof report !== 'object' || report === null)
    return [{ runner: 'Shipru', state: 'Unknown', note: 'Its report could not be read.' }];
  const ran = time(report.ran_at);
  if (ran === undefined || now.getTime() - ran.getTime() > SHIPRU_LATE_MS)
    return [{ runner: 'Shipru', state: 'Not responding', note: `Last report ${clock(ran)}.` }];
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
    .map((row) => {
      // Stuck, not working: its tries keep ending on the same trouble, or it has not left its step within the lease.
      const tries = typeof row.tries === 'number' ? row.tries : 0;
      const stepMinutes = typeof row.stage_minutes === 'number' ? row.stage_minutes : undefined;
      const failing = text(row.trouble) !== undefined && tries >= SHIPRU_FAILED_TRIES;
      const still = stepMinutes !== undefined && stepMinutes * 60_000 > SHIPRU_STEP_MS;
      const note = [
        failing ? `${tries} tries in a row ended by ${text(row.trouble)}` : '',
        still ? `in ${text(row.stage) ?? 'its step'} for ${stepMinutes} min` : '',
      ]
        .filter(Boolean)
        .join('; ');
      return {
        runner: 'Shipru',
        state: failing || still ? 'Stuck' : 'Working',
        item: text(row.item),
        model: text(row.writer),
        step: text(row.stage),
        since: time(row.taken),
        ...(note ? { note } : {}),
      } satisfies Line;
    });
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

/** Judge what was read at the moment `now`. A runner with no configured source is left off, not shown as idle. */
export function judge(found: Read, now: Date): Line[] {
  if (!found.configured) return [{ runner: 'All', state: 'Unknown', note: 'The page has no record store configured.' }];
  return [...(found.praxis ? praxis(found.praxis, now) : []), ...(found.shipru ? shipru(found.shipru, now) : [])];
}

/** Read and judge at once. */
export async function lines(s3: S3 | undefined, sources: Sources, now: Date): Promise<Line[]> {
  return judge(await read(s3, sources, now), now);
}
const COLOR: Record<State, string> = {
  Working: '#d7f5dd',
  Stuck: '#fdd8d8',
  Idle: '#e3ebff',
  'Not responding': '#fdd8d8',
  Unknown: '#fde9c8',
};

/** The table the page shows and replaces once a minute. Every value is escaped: records come from other programs. */
/** A run silent this long is not working now. */
const SILENT_MS = 24 * 3_600_000;

export function table(found: Line[], now: Date): string {
  const minutes = (since?: Date): string =>
    since ? `${Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000))} min` : '';
  // A run with no word for over a day is not working now: it has no ending record (a Praxis fix), so it gets one line.
  const silent = found.filter((line) => line.heard && now.getTime() - line.heard.getTime() > SILENT_MS);
  const rows = found
    .filter((line) => !silent.includes(line))
    .map(
      (line) =>
        `<tr><td>${html(line.runner)}</td><td style="background:${COLOR[line.state]}">${html(line.state)}</td><td>${html(line.item ?? '')}</td><td>${html(line.model ?? '')}</td><td>${html(line.step ?? '')}</td><td>${html(line.since ? clock(line.since) : '')}</td><td>${minutes(line.since)}</td><td>${html(line.note ?? '')}</td></tr>`,
    )
    .join('');
  return `<p class="as-of">Read ${html(clock(now))}</p><table><thead><tr><th>Runner</th><th>State</th><th>Item</th><th>Model</th><th>Step</th><th>Since</th><th>For</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table>${
    silent.length
      ? `<p class="note">${silent.length} old run${silent.length === 1 ? ' has' : 's have'} had no word for over a day and no ending record, so ${silent.length === 1 ? 'it is' : 'they are'} listed here, not as working: ${html(silent.map((line) => `${line.item ?? line.runner} (${line.state.toLowerCase()})`).join(', '))}.</p>`
      : ''
  }`;
}
