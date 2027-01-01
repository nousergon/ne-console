/**
 * The Now page: who is working, idle or not responding, read on each load from the records the runners write to
 * S3. State comes from the program that runs each worker, never from an agent's report on itself. A record that is
 * missing, unreadable or late reads Unknown or Not responding, never Idle. Nothing here touches the database.
 */
import { html } from './page.ts';
import { clock, instant, span, time } from './record.ts';
import type { S3 } from './s3.ts';

export type State = 'Working' | 'Waiting to start' | 'Stuck' | 'Waits for you' | 'Idle' | 'Not responding' | 'Unknown';
export type Line = {
  runner: string;
  state: State;
  item?: string | undefined;
  model?: string | undefined;
  step?: string | undefined;
  since?: Date | undefined;
  note?: string | undefined;
};
export type Sources = { shipru?: string };

/**
 * A Shipru issue that has not left its step for this long is stuck, not working: the lease the earlier runner gave a
 * run, since no Shipru step has a measured limit of its own yet.
 */
export const SHIPRU_STEP_MS = 8_460_000;
/** A Shipru issue whose last tries all ended on the same trouble this many times is stuck, however recent. */
export const SHIPRU_FAILED_TRIES = 3;
/** Shipru writes every 5 minutes; three missed reports is not responding. */
export const SHIPRU_LATE_MS = 15 * 60_000;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** What was read, before it is judged: a read can be shared, a judgement is made at the moment it is shown. */
export type Read = {
  configured: boolean;
  shipru?: { report?: Report };
};

/** Read every configured runner's records. */
export async function read(s3: S3 | undefined, sources: Sources): Promise<Read> {
  if (s3 === undefined) return { configured: false };
  const result: Read = { configured: true };
  if (sources.shipru === undefined) return result;
  try {
    result.shipru = { report: JSON.parse(await s3.get(sources.shipru)) as Report };
  } catch {
    result.shipru = {};
  }
  return result;
}

type Report = { ran_at?: unknown; rows?: unknown };
type Row = {
  table?: unknown;
  item?: unknown;
  stage?: unknown;
  pull?: unknown;
  writer?: unknown;
  taken?: unknown;
  ended?: unknown;
  worker?: unknown;
  trouble?: unknown;
  tries?: unknown;
  stage_minutes?: unknown;
};

/** Shipru: its 5-minute report. A worker warning can coexist with active or recently finished work. */
export function shipru(found: NonNullable<Read['shipru']>, now: Date, merges?: ReadonlySet<string>): Line[] {
  const report = found.report;
  if (report === undefined || typeof report !== 'object' || report === null)
    return [{ runner: 'Shipru', state: 'Unknown', note: 'Its report could not be read.' }];
  const ran = time(report.ran_at);
  if (ran === undefined || now.getTime() - ran.getTime() > SHIPRU_LATE_MS)
    return [{ runner: 'Shipru', state: 'Not responding', note: `Last report ${clock(ran)}.` }];
  const rows = (Array.isArray(report.rows) ? report.rows : []).filter(
    (row): row is Row => typeof row === 'object' && row !== null,
  );
  const worker = text(rows.find((row) => row.table === 'feed')?.worker);
  if (worker === undefined)
    return [{ runner: 'Shipru', state: 'Not responding', note: 'Its report does not say whether it runs.' }];
  const warning = worker === 'ok' ? undefined : worker;
  const issues = rows.filter((row) => row.table === 'issue');
  const working = issues
    .filter((row) => row.ended === null || (warning && row.ended === undefined))
    .map((row) => ({
      row,
      waits: row.stage === 'landing' && typeof row.pull === 'string' && !!merges?.has(row.pull),
    }))
    .sort((a, b) => Number(a.waits) - Number(b.waits))
    .map(({ row, waits }, index) => {
      // Stuck, not working: its tries keep ending on the same trouble, or it has not left its step within the lease.
      const tries = typeof row.tries === 'number' ? row.tries : 0;
      const stepMinutes = typeof row.stage_minutes === 'number' ? row.stage_minutes : undefined;
      // Taken but not started: Shipru lists the item before a writer picks it up.
      const queued = row.stage === 'ready';
      const failing = !waits && text(row.trouble) !== undefined && tries >= SHIPRU_FAILED_TRIES;
      const still = !waits && stepMinutes !== undefined && stepMinutes * 60_000 > SHIPRU_STEP_MS;
      const note = [
        waits ? 'its change waits for your merge' : '',
        failing ? `${tries} tries in a row ended by ${text(row.trouble)}` : '',
        still ? `in ${text(row.stage) ?? 'its step'} for ${span(stepMinutes * 60_000)}` : '',
        index === 0 ? warning : undefined,
      ]
        .filter(Boolean)
        .join('; ');
      return {
        runner: 'Shipru',
        state: waits ? 'Waits for you' : failing || still ? 'Stuck' : queued ? 'Waiting to start' : 'Working',
        item: text(row.item),
        model: text(row.writer),
        step: text(row.stage),
        since: time(row.taken),
        ...(note ? { note } : {}),
      } satisfies Line;
    });
  if (working.length) return working;
  const last = issues
    .filter((row) => {
      if (!warning) return time(row.ended);
      const ended = instant(row.ended);
      return ended !== undefined && ended <= now.getTime() && now.getTime() - ended <= 60 * 60_000;
    })
    .sort((a, b) => (time(b.ended)?.getTime() ?? 0) - (time(a.ended)?.getTime() ?? 0))[0];
  if (warning && !last) return [{ runner: 'Shipru', state: 'Not responding', note: warning }];
  return [
    {
      runner: 'Shipru',
      state: 'Idle',
      item: text(last?.item),
      since: time(last?.ended),
      note: [last ? 'Last finished item shown.' : 'Nothing finished in its report.', warning].filter(Boolean).join(' '),
    } satisfies Line,
  ];
}

/** Judge what was read at the moment `now`. A runner with no configured source is left off, not shown as idle. */
export function judge(found: Read, now: Date, merges?: ReadonlySet<string>): Line[] {
  if (!found.configured) return [{ runner: 'All', state: 'Unknown', note: 'The page has no record store configured.' }];
  return found.shipru ? shipru(found.shipru, now, merges) : [];
}

/** Read and judge at once. */
export async function lines(s3: S3 | undefined, sources: Sources, now: Date): Promise<Line[]> {
  return judge(await read(s3, sources), now);
}
const CALM = '#e3ebff';
const COLOR: Record<State, string> = {
  Working: '#d7f5dd',
  'Waiting to start': '#eeeeee',
  Stuck: '#fdd8d8',
  'Waits for you': CALM,
  Idle: CALM,
  'Not responding': '#fdd8d8',
  Unknown: '#fde9c8',
};

/** The table the page shows and replaces once a minute. Every value is escaped: records come from other programs. */
export function table(found: Line[], now: Date): string {
  const minutes = (since?: Date): string => (since ? span(now.getTime() - since.getTime()) : '');
  const rows = found
    .map(
      (line) =>
        `<tr><td>${html(line.runner)}</td><td style="background:${COLOR[line.state]}">${html(line.state)}</td><td>${html(line.item ?? '')}</td><td>${html(line.model ?? '')}</td><td>${html(line.step ?? '')}</td><td>${html(line.since ? clock(line.since) : '')}</td><td>${minutes(line.since)}</td><td>${html(line.note ?? '')}</td></tr>`,
    )
    .join('');
  return `<p class="as-of">Read ${html(clock(now))}</p><table><thead><tr><th>Runner</th><th>State</th><th>Item</th><th>Model</th><th>Step</th><th>Since</th><th>For</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table>`;
}
