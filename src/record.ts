/**
 * One check's record in S3: its verdict `latest.json` and its table `rows.json`, as `run_check` publishes them. A
 * table that is missing, unreadable or past its verdict's valid-until time is named as a problem, so an empty or old
 * table never reads as all clear.
 */
import { html } from './page.ts';
import type { S3 } from './s3.ts';

/** What was read, before it is judged: its age is judged when it is shown, not when it was read. */
export type Record_ = {
  rows: Record<string, unknown>[];
  unread?: string;
  ranAt?: Date;
  validUntil?: Date;
  status?: string;
  summary?: string;
};

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const NO_PULL = 'no pull request yet';
/** Shipru may supply a branch search before a pull request exists. */
export const pullRequest = (value: unknown): string | undefined =>
  /^https:\/\/github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+\/pull\/[1-9]\d*$/.exec(text(value))?.[0];
/** A JSON value read loosely: a record's field that is missing or of the wrong kind reads as empty, never throws. */
export type Json = Record<string, unknown>;
export const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
export const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
export const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
export const time = (value: unknown): Date | undefined => {
  const parsed = typeof value === 'string' ? new Date(value) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
};
/** A full RFC 3339 instant as written by record producers: no bare dates or normalized invalid days. */
const CLOCK = '(?:[01]\\d|2[0-3]):[0-5]\\d';
const INSTANT = new RegExp(`^(\\d{4})-(\\d{2})-(\\d{2})T${CLOCK}:[0-5]\\d(?:\\.\\d+)?(?:Z|[+-]${CLOCK})$`);
export const instant = (value: unknown): number | undefined => {
  const found = typeof value === 'string' ? INSTANT.exec(value) : null;
  if (!found) return undefined;
  const [year, month, date] = [Number(found[1]), Number(found[2]), Number(found[3])];
  const real = new Date(Date.UTC(year, month - 1, date));
  if (real.getUTCMonth() !== month - 1 || real.getUTCDate() !== date) return undefined;
  const at = Date.parse(value as string);
  return Number.isNaN(at) ? undefined : at;
};
const settled = (found: PromiseSettledResult<string>): unknown => {
  try {
    return found.status === 'fulfilled' ? JSON.parse(found.value) : undefined;
  } catch {
    return undefined;
  }
};
/** One JSON record from S3: an empty object when there is no store or key, or the file can't be read or isn't JSON. */
export const json = async (s3: S3 | undefined, key: string | undefined): Promise<Json> => {
  if (s3 === undefined || !key) return {};
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
};

/** When a record was written: the first timestamp field it carries. */
const WRITTEN = ['ran_at', 'generated_utc', 'generated_at', 'observed_at', 'metrics_at'] as const;

/**
 * Why a record can't be trusted at `now`, if it can't: it was not read, says nothing of when it was written, or is
 * older than its own `valid_until`, twice its `cadence_minutes`, or else `maxMs`. Every page judges every record it
 * shows through this one rule, so a writer that stops leaves an "out of date" line, never its last good answer.
 */
export function stale(found: Json, now: Date, maxMs: number, what: string): string | undefined {
  if (Object.keys(found).length === 0) return `The ${what} could not be read.`;
  const until = time(found.valid_until);
  const written = WRITTEN.map((field) => time(found[field])).find((at) => at !== undefined);
  const cadence = num(found.cadence_minutes);
  const limit = until ?? (written && new Date(written.getTime() + (cadence ? 2 * cadence * 60_000 : maxMs)));
  if (limit === undefined) return `The ${what} does not say when it was written.`;
  return limit.getTime() < now.getTime()
    ? `The ${what} is out of date: it was written ${written ? clock(written) : 'at an unknown time'}.`
    : undefined;
}

/**
 * A record as a page may use it: the record itself while it can be trusted, else an empty record and the reason. A
 * page reads every record that sets its verdict through this, so an old record's last values never reach a tile, a
 * verdict or an all-clear line: they read as unknown, with the reason shown. `needs` names the fields the page reads
 * its verdict and all-clear lines from; a record that lacks one is not used either.
 */
export function fresh(
  found: Json | undefined,
  now: Date,
  maxMs: number,
  what: string,
  needs: Shape = {},
): { value: Json; problem?: string } {
  const problem = stale(found ?? {}, now, maxMs, what) ?? missing(found ?? {}, needs, what);
  return problem === undefined ? { value: found ?? {} } : { value: {}, problem };
}

/** The fields a page needs a record to carry, and their kind: a record without one is not used. */
export type Shape = Record<string, 'list' | 'object' | 'number' | 'string'>;
const KIND: Record<Shape[string], (value: unknown) => boolean> = {
  list: Array.isArray,
  object: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  string: (value) => typeof value === 'string' && value !== '',
};
/** Why a record lacks what its page needs, if it does: a partial record says so, never reads as empty. */
export function missing(found: Json, needs: Shape, what: string): string | undefined {
  const lacking = Object.entries(needs)
    .filter(([field, kind]) => !KIND[kind](found[field]))
    .map(([field]) => field);
  return lacking.length ? `The ${what} lacks ${lacking.join(', ')}.` : undefined;
}

/** A daily writer's record, with six hours' slack: the age past which a record that names no cadence of its own is out of date. */
export const DAILY_MAX_MS = 30 * 3_600_000;
/** Whether a daily table's newest day (YYYY-MM-DD) is older than the day before yesterday, or not a day at all. */
export const dayBehind = (day: string, now: Date): boolean => {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) || now.getTime() - at > 2 * 86_400_000;
};
/** A check verdict as a page reads it: ok, not ok, or unknown when it is missing or out of date. */
export function verdictOf(check: Json, now: Date): 'ok' | 'bad' | 'unknown' {
  if (stale(check, now, DAILY_MAX_MS, 'check') !== undefined) return 'unknown';
  return text(check.status) === 'ok' ? 'ok' : 'bad';
}

/**
 * Whether a table and a verdict come from one run: the writer stores the rows, then that run's verdict, a moment
 * later. Rows newer than the verdict (beyond clock rounding) belong to a run that has not judged itself yet; a verdict
 * long after the rows judged other rows. Either way the verdict says nothing about these rows.
 */
export const SAME_RUN_MS = 5_000;
export const sameRun = (rowsAt: unknown, ranAt: unknown): boolean => {
  const after = Date.parse(text(ranAt)) - Date.parse(text(rowsAt));
  return after >= -1_000 && after <= SAME_RUN_MS;
};

/** Read the check's verdict and rows under `prefix`, such as `ops/checks/open-asks/`. `what` names the table. */
export async function record(s3: S3 | undefined, prefix: string | undefined, what: string): Promise<Record_> {
  if (s3 === undefined || !prefix) return { rows: [], unread: 'The page has no record store configured.' };
  const [verdict, listed] = await Promise.allSettled([s3.get(`${prefix}latest.json`), s3.get(`${prefix}rows.json`)]);
  const table = settled(listed) as { rows?: unknown; generated_utc?: unknown } | undefined;
  const rows = table?.rows;
  if (!Array.isArray(rows)) return { rows: [], unread: `The ${what} could not be read.` };
  const found: Record_ = {
    rows: rows.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null),
  };
  const head = settled(verdict);
  const fields = typeof head === 'object' && head !== null ? (head as Record<string, unknown>) : {};
  // A verdict from another run says nothing about these rows: they are treated as not judged.
  found.status = sameRun(table?.generated_utc, fields.ran_at) ? text(fields.status) : 'from another run';
  found.summary = text(fields.summary);
  const ranAt = time(fields.ran_at);
  const validUntil = time(fields.valid_until);
  if (ranAt) found.ranAt = ranAt;
  if (validUntil) found.validUntil = validUntil;
  return found;
}

/** A moment as the reader lives it: Pacific time to the minute, "Thu Dec 24, 5:33 PM PT". The one clock of every page. */
const PACIFIC = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
/** A length of time as people say it: minutes under an hour, hours under two days, then days. */
export const span = (ms: number): string => {
  const minutes = ms / 60_000;
  return minutes < 60
    ? `${Math.max(0, Math.round(minutes))} min`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)} h`
      : `${Math.round(minutes / 1440)} days`;
};

const PACIFIC_SECOND = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});
/** A reading taken seconds ago is said to the second, so a page left open shows how old it has become. */
export const clockSecond = (at: Date): string =>
  Number.isNaN(at.getTime()) ? 'an unknown time' : `${PACIFIC_SECOND.format(at)} PT`;

export const clock = (at: Date | undefined): string =>
  at === undefined || Number.isNaN(at.getTime()) ? 'an unknown time' : `${PACIFIC.format(at)} PT`;

/** Why the table can't be trusted at `now`, if it can't. `what` names it. */
export function problem(found: Record_, now: Date, what: string): string | undefined {
  if (found.unread) return found.unread;
  if (found.validUntil === undefined || found.validUntil.getTime() < now.getTime())
    return `The ${what} is out of date: its check last ran ${found.ranAt ? clock(found.ranAt) : 'at an unknown time'}.`;
  if (found.status !== 'ok') return `Its check says ${found.status || 'nothing'}: ${found.summary ?? ''}`;
  return undefined;
}

/** The line above a table: its problem, or when it was checked and read. */
export function head(found: Record_, now: Date, what: string): string {
  const wrong = problem(found, now, what);
  return wrong
    ? `<p class="problem">${html(wrong)}</p>`
    : `<p class="as-of">Checked ${html(clock(found.ranAt))}, read ${html(clock(now))}</p>`;
}

/** A plan item's open review. Undefined means no review (including older rows); null means unknown. */
export function itemReview(row: Json | undefined): { since: number; url: string } | null | undefined {
  const { review_since, review_url } = row ?? {};
  if ((review_since === undefined && review_url === undefined) || (review_since === null && review_url === null))
    return undefined;
  const since = instant(review_since);
  const url = text(review_url);
  return since === undefined || !url.trim() ? null : { since, url };
}

/** A proof wait is exactly "proof" or "proof: " followed by the reason. */
export const waitsForProof = (row: Json): boolean =>
  row.state === 'waiting' && /^proof(?:: \S.*)?$/.test(text(row.waits_for));

/**
 * A plan item as it stands once GitHub's blockers are read: the issue ledger lists each item's `blocked_by` with each
 * blocker's live state. An open blocker makes an item that is not being worked on wait for it; when every blocker has
 * closed, an item that waited (for anything but proof of its own close) is ready again, so it no longer reads as
 * waiting. Done and dropped items are left as they are.
 */
export function standing(row: Json): Json {
  const blockers = list(row.blocked_by);
  const state = text(row.state);
  if (blockers.length === 0 || state === 'done' || state === 'dropped') return row;
  const open = blockers.filter((one) => one.open === true);
  if (open.length) {
    const named = open.map((one) => `${text(one.item)} (open)`).join(', ');
    return {
      ...row,
      state: state === 'in progress' ? state : 'waiting',
      waits_for: `blocked by ${named}`,
      blockers: open,
    };
  }
  if (state === 'waiting' && !waitsForProof(row)) {
    return { ...row, state: 'not started', waits_for: null, cleared: blockers.map((one) => text(one.item)).join(', ') };
  }
  return row;
}
