/**
 * The week's plans from the issue ledger's cycle.json, read once and strictly. Every reader of the plans (the score,
 * what is left, what was added, the burn-up and last week's score) takes them from here, so each rule about what a
 * valid plan is lives in one place. Anything the ledger's contract does not allow makes the whole record not known,
 * with the reason: a page never scores a partial or ambiguous plan.
 */
import { fresh, type Json, text } from './record.ts';

export const WEEK = 'ops/checks/issue-ledger/cycle.json';
const STATES = ['open', 'finished', 'not planned'] as const;
export type State = (typeof STATES)[number];
/** One issue on a plan. Times are epoch milliseconds. */
export type Entry = {
  item: string;
  title: string;
  url: string;
  track: string;
  state: State;
  closed: number | undefined;
} & ({ added: true; milestoned: number } | { added: false; milestoned: number | undefined });
/** `due` is the plan's last day, a Pacific calendar date (YYYY-MM-DD), as the milestone gives it. */
export type Plan = { name: string; starts: number; due: string; entries: Entry[] };
export type Plans = { plans: Plan[]; problem?: string };

// A full RFC 3339 instant: a real calendar date, hours, minutes and seconds in range, and an offset. A bare date, a
// time without seconds, hour 24, or anything else that JavaScript happens to parse is refused.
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
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const calendar = (value: unknown): string | undefined => {
  const found = typeof value === 'string' ? DATE.exec(value) : null;
  if (!found) return undefined;
  const at = new Date(Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3])));
  return at.toISOString().slice(0, 10) === value ? value : undefined;
};
const PACIFIC = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
/** The Pacific calendar date of an instant. */
export const pacific = (at: number | Date): string => PACIFIC.format(at).padStart(10, '0');
/** Whether the plan's last day is over, in Pacific time. */
export const ended = (plan: Plan, now: Date): boolean => pacific(now) > plan.due;

/** The plan's Pacific dates, inclusive. Use UTC only to step calendar labels, so daylight saving cannot skip a day. */
export function* days(plan: Plan): Generator<string> {
  const first = pacific(plan.starts);
  const date = new Date(`${first}T00:00:00Z`);
  for (let label = first; label <= plan.due; label = date.toISOString().slice(0, 10)) {
    yield label;
    if (label === plan.due) break;
    date.setUTCDate(date.getUTCDate() + 1);
  }
}
// null or absent is no time; anything else must be an instant.
const optional = (value: unknown): number | undefined | false =>
  value === null || value === undefined ? undefined : (instant(value) ?? false);

// Keep the URL parser's canonical spelling so the shared HTTPS link renderer accepts it.
const issueLink = (value: unknown): URL | undefined => {
  if (typeof value !== 'string') return undefined;
  const url = URL.parse(value);
  return url?.protocol === 'https:' && url.hostname && !url.username && !url.password ? url : undefined;
};

/**
 * Each plan in the record, oldest first, or the reason the record can't be trusted. `maxMs` is the ledger's freshness
 * limit, which its caller owns. A reason is a fixed phrase and never repeats a value from the record.
 */
export function plans(found: Json | undefined, now: Date, maxMs: number): Plans {
  const record = fresh(found, now, maxMs, "week's plan record", { rows: 'list' });
  if (record.problem) return { plans: [], problem: "The week's plan record is missing or not current." };
  const fail = (why: string): Plans => ({ plans: [], problem: `The week's plan record ${why}.` });
  const read = instant(record.value.generated_utc);
  if (read === undefined) return fail('has no valid time it was written');
  if (pacific(read) > pacific(now)) return fail('was written on a future Pacific day');
  const byName = new Map<string, Plan>();
  const seen = new Map<string, Set<string>>();
  const rows: unknown[] = Array.isArray(record.value.rows) ? record.value.rows : [];
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || (raw as Json).table !== 'cycle')
      return fail('has a row that is not a plan row');
    const row = raw as Json;
    const name = typeof row.milestone === 'string' ? row.milestone.trim() : '';
    const item = typeof row.item === 'string' ? row.item.trim() : '';
    if (!name || !item) return fail('has a row with no milestone or no item');
    const starts = instant(row.starts);
    const due = calendar(row.due);
    const closed = optional(row.closed_at);
    const milestoned = optional(row.milestoned_at);
    const state = STATES.find((one) => one === row.state);
    const link = issueLink(row.url);
    const title = text(row.title).trim();
    const track = row.track;
    if (starts === undefined || due === undefined || due < pacific(starts)) return fail('has a bad start or due date');
    if (state === undefined || typeof row.added !== 'boolean') return fail('has a bad state or added flag');
    if (closed === false || milestoned === false) return fail('has a bad date');
    if ((state === 'open') !== (closed === undefined)) return fail('has a state and a close time that disagree');
    if (closed !== undefined && closed > read) return fail('has a close after the record was written');
    if (!link) return fail('has an issue without a valid https link');
    if (!title) return fail('has an issue without a title');
    if (track !== null && (typeof track !== 'string' || !track.trim())) return fail('has a bad track');
    const plan = byName.get(name) ?? { name, starts, due, entries: [] };
    if (plan.starts !== starts || plan.due !== due) return fail('gives one plan two start or due dates');
    const keys = seen.get(name) ?? new Set<string>();
    // Two links name one issue when their host and path agree.
    const address = `link ${link.hostname}${link.pathname.replace(/\/+$/, '')}`;
    if (keys.has(`item ${item}`) || keys.has(address)) return fail('lists one issue twice');
    keys.add(`item ${item}`);
    keys.add(address);
    seen.set(name, keys);
    const entry = { item, title, url: link.href, track: track ?? '', state, closed };
    if (row.added) {
      if (milestoned === undefined) return fail('has an added issue with no addition time');
      plan.entries.push({ ...entry, added: true, milestoned });
    } else {
      plan.entries.push({ ...entry, added: false, milestoned });
    }
    byName.set(name, plan);
  }
  const all = [...byName.values()].sort((a, b) => a.starts - b.starts);
  if (all.some((one, at) => at > 0 && all[at - 1]?.starts === one.starts)) return fail('has two plans with one start');
  return { plans: all };
}

/** The plan in force (the newest that has started) and the one before it. */
export function current(found: Plans, now: Date): { plan: Plan | undefined; previous: Plan | undefined } {
  const begun = found.plans.filter((one) => one.starts <= now.getTime());
  return { plan: begun.at(-1), previous: begun.at(-2) };
}
