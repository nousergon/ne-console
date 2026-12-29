/**
 * Shipru, the runner taking over from Praxis: what it landed, what it holds now, what stopped and why, and which models
 * did the work. Reads Shipru's own record; its work in flight is its slice of the Work board. When Praxis retires,
 * Praxis's page goes and this one stays.
 */
import { type Tile, table, top, usd } from './blocks.ts';
import { html } from './page.ts';
import { fresh, generatedAt, HOURLY_MAX_MS, type Json, list, num, object, text } from './record.ts';

/** Shipru writes every few minutes; past an hour its record says nothing about now. */
const MAX_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Each day's merged changes and how many came from Shipru, written hourly by the issue ledger. */
export const SHARE = 'ops/checks/issue-ledger/share.json';
const SHARE_DAYS = 14;

type ShareDay = { day: string; author: number; merged: number; share: string; note: string };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const isDay = (value: string): boolean => {
  const match = DAY.exec(value);
  if (!match) return false;
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toISOString().slice(0, 10) === value;
};

/**
 * The share record's days within the 14-day window ending on its generated_utc day, each validated with its
 * whole-percent share. Missing, old, malformed or repeated rows make the whole record not known.
 */
export function shareDays(found: Json, now: Date): { days: ShareDay[]; problem?: string } {
  const what = 'share of merged changes';
  const written = generatedAt(found, now, HOURLY_MAX_MS, what);
  if (written.problem) return { days: [], problem: written.problem };
  if (written.at === undefined) return { days: [], problem: `The ${what} does not say when it was written.` };
  const rows = found.rows;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > SHARE_DAYS)
    return { days: [], problem: `The ${what} has no usable daily rows.` };
  const endDay = new Date(written.at).toISOString().slice(0, 10);
  const endAt = Date.parse(`${endDay}T00:00:00Z`);
  const window = new Set<string>();
  for (let i = 0; i < SHARE_DAYS; i++) window.add(new Date(endAt - i * DAY_MS).toISOString().slice(0, 10));
  const seen = new Set<string>();
  const days: ShareDay[] = [];
  for (const raw of rows) {
    const row = object(raw);
    const day = text(row.day);
    if (!isDay(day) || !window.has(day) || seen.has(day))
      return { days: [], problem: `The ${what} has an invalid, repeated or out-of-window day.` };
    seen.add(day);
    const author = num(row.author);
    const merged = num(row.merged);
    if (
      author === undefined ||
      merged === undefined ||
      !Number.isSafeInteger(author) ||
      !Number.isSafeInteger(merged) ||
      author < 0 ||
      merged < 0 ||
      author > merged
    )
      return { days: [], problem: `The ${what} has an invalid count.` };
    days.push({
      day,
      author,
      merged,
      share: merged === 0 ? 'nothing merged' : `${Math.round((100 * author) / merged)}%`,
      note: merged === 0 ? '' : `${author} of ${merged}`,
    });
  }
  return { days: days.sort((a, b) => b.day.localeCompare(a.day)) };
}

/**
 * Why Shipru stopped an issue, what happens next and who does it. A reason this page does not know is named, never
 * guessed.
 */
const NEXT: Record<string, string> = {
  no_agent:
    "No model was free to take it. Shipru's owner checks its model list; the issue is taken again once one is free.",
  out_of_attempts:
    'Every try failed. A person reads its last comment on the issue, then rewrites or splits the issue and marks it ready.',
};

const at = (value: unknown): number | undefined => {
  const moment = Date.parse(text(value));
  return Number.isNaN(moment) ? undefined : moment;
};

/** What Shipru did since `from`: landed, its longest idle stretch, and its reviews open now with the oldest. */
export type Night = {
  landed: number;
  idle?: { minutes: number; from: number; to: number };
  reviews: number;
  oldestMinutes?: number;
};
/** Shown only from this long: shorter gaps between tries are how Shipru works, not idleness. */
const IDLE_MIN_MINUTES = 30;
/** A run in these stages has its pull request open for review or merging, as on the Work board. */
const IN_REVIEW = new Set(['reviewing', 'landing']);

/**
 * Shipru's night from its issue rows: an issue counts as landed when it landed inside the night, Shipru was idle while
 * no run was open, and a review is open while a run in review has not ended. Each run is one row from taken to ended.
 */
export function night(record: Json, from: number, now: Date): Night {
  const end = now.getTime();
  const runs = list(record.rows).filter((row) => row.table === 'issue');
  const landed = runs.filter((row) => {
    const ended = at(row.ended);
    return text(row.stage) === 'landed' && ended !== undefined && ended > from && ended <= end;
  }).length;
  // The busy spans, clipped to the night and merged in order; the idle stretches lie between them.
  const spans = runs
    .map((row): [number, number] => [Math.max(at(row.taken) ?? end, from), Math.min(at(row.ended) ?? end, end)])
    .filter(([start, stop]) => start < stop)
    .sort((a, b) => a[0] - b[0]);
  let idle: Night['idle'];
  let cursor = from;
  for (const [start, stop] of [...spans, [end, end] as [number, number]]) {
    if (
      start > cursor &&
      start - cursor >= IDLE_MIN_MINUTES * 60_000 &&
      (!idle || start - cursor > idle.minutes * 60_000)
    )
      idle = { minutes: Math.round((start - cursor) / 60_000), from: cursor, to: start };
    cursor = Math.max(cursor, stop);
  }
  const open = runs.filter((row) => IN_REVIEW.has(text(row.stage)) && at(row.ended) === undefined);
  const oldest = Math.min(...open.map((row) => at(row.taken) ?? end));
  return {
    landed,
    ...(idle ? { idle } : {}),
    reviews: open.length,
    ...(open.length ? { oldestMinutes: Math.round((end - oldest) / 60_000) } : {}),
  };
}

export function page(record: Json, work: string, components: string, share: Json, now: Date): string;
export function page(record: Json, work: string, components: string, now: Date): string;
export function page(record: Json, work: string, components: string, shareOrNow: Json | Date, maybeNow?: Date): string {
  const now = shareOrNow instanceof Date ? shareOrNow : (maybeNow as Date);
  const share = shareOrNow instanceof Date ? {} : shareOrNow;
  const read = fresh(record, now, MAX_MS, 'Shipru record', { rows: 'list' });
  const rows = read.problem ? [] : list(read.value.rows);
  const issues = rows.filter((row) => row.table === 'issue');
  const ended = (row: Json, span: number): boolean => {
    const when = at(row.ended);
    return when !== undefined && now.getTime() - when <= span;
  };
  // One row per issue, its latest try: an issue tried three times is one issue, and lands once.
  const latest = new Map<string, Json>();
  for (const row of issues) {
    const seen = latest.get(text(row.item));
    if (!seen || (at(row.taken) ?? 0) >= (at(seen.taken) ?? 0)) latest.set(text(row.item), row);
  }
  const landed = [...latest.values()].filter((row) => text(row.stage) === 'landed' && ended(row, DAY_MS));
  // A withdrawal before any draft was never work, so it is no stop.
  const stopped = [...latest.values()].filter(
    (row) =>
      (text(row.stage) === 'stopped' || (text(row.stage) === 'withdrawn' && (num(row.drafts) ?? 0) > 0)) &&
      ended(row, DAY_MS),
  );
  const open = [...latest.values()].filter((row) => !text(row.ended) && text(row.stage) !== 'ready');
  const waiting = [...latest.values()].filter((row) => !text(row.ended) && text(row.stage) === 'ready');
  const shareRead = shareDays(share, now);
  const today = now.toISOString().slice(0, 10);
  const todayShare = shareRead.days.find((row) => row.day === today);
  const shareUnknown = shareRead.problem !== undefined || todayShare === undefined;
  const unknown = read.problem ? 'not known' : undefined;
  const numbers: Tile[] = [
    { label: 'Landed, last 24 hours', value: unknown ?? String(landed.length), note: 'merged into main' },
    { label: 'Being worked on now', value: unknown ?? String(open.length), note: 'drafting, checking or in review' },
    { label: 'Waiting to be taken', value: unknown ?? String(waiting.length), note: 'marked ready' },
    {
      label: 'Stopped, last 24 hours',
      value: unknown ?? String(stopped.length),
      note: 'each has its next step below',
      tone: read.problem ? 'unknown' : stopped.length ? 'bad' : 'good',
    },
    {
      label: 'Share of merged changes today',
      value: shareUnknown ? 'Not known' : todayShare.share,
      ...(shareUnknown
        ? { note: shareRead.problem ?? 'no row for today' }
        : todayShare.note
          ? { note: todayShare.note }
          : {}),
      tone: shareUnknown ? 'unknown' : 'plain',
    },
  ];
  const said = read.problem
    ? "Shipru's work is not known."
    : `Shipru landed ${landed.length} in the last 24 hours; ${open.length} being worked on, ${waiting.length} waiting, ${stopped.length} stopped.`;
  const stops = table(
    ['Issue', 'Stopped', 'Why', 'Next step'],
    [...stopped]
      .sort((a, b) => (at(b.ended) ?? 0) - (at(a.ended) ?? 0))
      .map((row) => {
        const why = text(row.why) || (text(row.stage) === 'withdrawn' ? 'withdrawn after a draft' : 'not recorded');
        return {
          cells: [
            text(row.item).split(':')[0] ?? '',
            text(row.ended).slice(0, 16).replace('T', ' '),
            why.replace(/_/g, ' '),
            NEXT[why] ?? `Not known for "${why}": its last comment on the issue says what went wrong.`,
          ],
          tone: 'bad' as const,
        };
      }),
    read.problem ? 'Not known: see the reason above.' : 'Nothing stopped in the last 24 hours.',
  );
  const models = table(
    ['Model', 'Role', 'Sessions', 'Landed', 'Cost'],
    rows
      .filter((row) => row.table === 'model')
      .map((row) => ({
        cells: [
          text(row.model),
          text(row.role),
          String(num(row.sessions) ?? 0),
          String(num(row.landed) ?? 0),
          usd(num(row.usd)),
        ],
      })),
    read.problem ? 'Not known: see the reason above.' : 'No model ran today.',
  );
  const shareTable = table(
    ['Day', 'By Shipru', 'All', 'Share'],
    shareRead.days.map((row) => ({
      cells: [row.day, String(row.author), String(row.merged), row.share],
    })),
    shareRead.problem ? 'Not known: see the reason above.' : 'No days recorded.',
  );
  const comparison = table(
    ['Model', 'Solved', 'Minutes', 'Cost'],
    rows
      .filter((row) => row.table === 'compare')
      .sort((a, b) => (num(b.solved) ?? 0) - (num(a.solved) ?? 0) || (num(a.minutes) ?? 0) - (num(b.minutes) ?? 0))
      .map((row) => {
        const cost = num(row.usd);
        return {
          cells: [
            text(row.model),
            `${num(row.solved) ?? 0} of ${num(row.of) ?? 0}`,
            String(num(row.minutes) ?? 0),
            (num(row.unknown_cost) ?? 0) > 0 && cost === 0 ? 'on a plan' : usd(cost),
          ],
        };
      }),
    read.problem ? 'Not known: see the reason above.' : 'No comparison yet.',
  );
  return [
    top(said, 'plain', numbers, { problems: [read.problem, shareRead.problem] }),
    '<p class="note">Shipru takes issues marked ready, drafts the change, checks it, has it reviewed and merges it. This page shows what it landed, what it holds now and what stopped. How it compares with Praxis on the same issues is on the Shipru vs Praxis page.</p>',
    `<h2>Stopped in the last 24 hours</h2>${stops}`,
    `<h2>Work in flight</h2>${work}`,
    `<h2>Share of merged changes, day by day</h2><p class="note">${html("Without the changes that only follow a release, and without the plan's own repository.")}</p>${shareTable}`,
    `<h2>Models</h2>${models}`,
    `<h2>Which model solves most</h2><p class="note">${html('Every night each model tries issues that were solved before. A task counts as solved when the tests of the real change pass.')}</p>${comparison}`,
    read.problem ? '' : `<p class="note">${html(text(read.value.summary))}</p>`,
    components,
  ].join('');
}
