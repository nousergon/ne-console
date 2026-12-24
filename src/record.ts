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
/** A JSON value read loosely: a record's field that is missing or of the wrong kind reads as empty, never throws. */
export type Json = Record<string, unknown>;
export const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
export const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
export const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const time = (value: unknown): Date | undefined => {
  const parsed = typeof value === 'string' ? new Date(value) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
};
const json = (found: PromiseSettledResult<string>): unknown => {
  try {
    return found.status === 'fulfilled' ? JSON.parse(found.value) : undefined;
  } catch {
    return undefined;
  }
};

/** Read the check's verdict and rows under `prefix`, such as `ops/checks/open-asks/`. `what` names the table. */
export async function record(s3: S3 | undefined, prefix: string | undefined, what: string): Promise<Record_> {
  if (s3 === undefined || !prefix) return { rows: [], unread: 'The page has no record store configured.' };
  const [verdict, listed] = await Promise.allSettled([s3.get(`${prefix}latest.json`), s3.get(`${prefix}rows.json`)]);
  const rows = (json(listed) as { rows?: unknown } | undefined)?.rows;
  if (!Array.isArray(rows)) return { rows: [], unread: `The ${what} could not be read.` };
  const found: Record_ = {
    rows: rows.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null),
  };
  const head = json(verdict);
  const fields = typeof head === 'object' && head !== null ? (head as Record<string, unknown>) : {};
  found.status = text(fields.status);
  found.summary = text(fields.summary);
  const ranAt = time(fields.ran_at);
  const validUntil = time(fields.valid_until);
  if (ranAt) found.ranAt = ranAt;
  if (validUntil) found.validUntil = validUntil;
  return found;
}

const minute = (at: Date): string => at.toISOString().replace('T', ' ').slice(0, 16);

/** Why the table can't be trusted at `now`, if it can't. `what` names it. */
export function problem(found: Record_, now: Date, what: string): string | undefined {
  if (found.unread) return found.unread;
  if (found.validUntil === undefined || found.validUntil.getTime() < now.getTime())
    return `The ${what} is out of date: its check last ran ${found.ranAt ? `${minute(found.ranAt)} UTC` : 'at an unknown time'}.`;
  if (found.status !== 'ok') return `Its check says ${found.status || 'nothing'}: ${found.summary ?? ''}`;
  return undefined;
}

/** The line above a table: its problem, or when it was checked and read. */
export function head(found: Record_, now: Date, what: string): string {
  const wrong = problem(found, now, what);
  return wrong
    ? `<p class="problem">${html(wrong)}</p>`
    : `<p class="as-of">Checked ${html(found.ranAt ? minute(found.ranAt) : '')} UTC, read ${html(minute(now))} UTC</p>`;
}
