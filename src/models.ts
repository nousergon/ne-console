/**
 * Models: what each language model used and cost over the last complete usage days, from the router's daily usage
 * table. A figure is the sum of every row of its model, or it is not known: never a sum of a part. Below it, who
 * uses which model, and from Shipru's record what each writer's finished work cost, how often it passes its first
 * review and how strict each reviewer is.
 */
import { heading, pct, problems, table, usageDay, usageEnd, verdict } from './blocks.ts';
import { callers, modelKey, modelName, splitProbes } from './callers.ts';
import { finished } from './finished.ts';
import { html } from './page.ts';
import { dollars, isCount } from './price.ts';
import { DAILY_MAX_MS, fresh, instant, type Json, list, num, stale, text, time } from './record.ts';
import { reviewers } from './reviewers.ts';
import { DAY, isDetail, isTotal, type Read } from './router.ts';
import { SHIPRU_MAX_MS } from './shipru.ts';
import { writers } from './writers.ts';

const DAYS_SHOWN = 7;
const UNKNOWN = 'not known';
const PLAN = 'in the plan';

const midnight = (day: string) => instant(`${day}T00:00:00Z`);

/** The sum over all rows, or undefined when any row lacks a valid value. */
function sum(rows: Json[], value: (row: Json) => number | undefined): number | undefined {
  let total = 0;
  for (const row of rows) {
    const one = value(row);
    if (one === undefined) return undefined;
    total += one;
  }
  return total;
}
/** A row's count, which can't be more than the count it is a part of. */
const count =
  (field: string, whole = field) =>
  (row: Json): number | undefined => {
    const [value, most] = [row[field], row[whole]];
    return isCount(value) && isCount(most) && value <= most ? value : undefined;
  };
const calls = count('calls');
const failed = count('calls_failed', 'calls');
const unpriced = count('calls_unpriced', 'calls');

/**
 * A row's spend, unless a successful call in it may have no price: its counts do not say which calls lack one, so a
 * call without a price is known to have failed only when every call did.
 */
function spent(row: Json): number | undefined {
  const cost = num(row.spend_usd);
  const without = unpriced(row);
  if (cost === undefined || cost < 0 || without === undefined) return undefined;
  return without === 0 || failed(row) === row.calls ? cost : undefined;
}

/** Why a day can't be used, if it can't. */
function unusable(day: string, rows: Json[]): string | undefined {
  if (midnight(day) === undefined) return 'not a real date';
  const totals = rows.filter(isTotal);
  if (totals.length === 0) return 'no total';
  if (totals.some((row) => row.state !== 'complete')) return 'not complete';
  const added = sum(rows.filter(isDetail), calls);
  return added !== undefined && totals.every((row) => row.calls === added)
    ? undefined
    : 'its rows do not add up to its total';
}

/** A day by its end, as readers know it; by its own date when its end is not recorded. */
function named(day: string, rows: Json[]): string {
  const row = rows.find((one) => time(one.day_end));
  return row ? `the day ending ${usageEnd(row)}` : DAY.test(day) ? `the day of ${day}` : 'rows without a date';
}

/** The days to use, newest first, and each newer day left out with the reason. */
function pick(rows: Json[], now: Date) {
  const days = Map.groupBy(rows, (row) => text(row.day));
  const newest = [...days.keys()].sort().reverse();
  const used = newest.filter((day) => unusable(day, days.get(day) ?? []) === undefined).slice(0, DAYS_SHOWN);
  const oldest = used.at(-1);
  // A day the record skips is left out as well.
  const last = newest.find((day) => midnight(day) !== undefined);
  for (let at = midnight(oldest ?? ''); at !== undefined && at <= now.getTime(); at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10);
    if (last !== undefined && day < last && !days.has(day)) days.set(day, []);
  }
  const from = used.length === DAYS_SHOWN ? (oldest ?? '') : '';
  const left = [...days]
    .filter(([day]) => !used.includes(day) && (day > from || !DAY.test(day)))
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, found]) => `${named(day, found)} (${found.length ? unusable(day, found) : 'no rows'})`);
  return { used, left: [...new Set(left)] };
}

function cells(model: string, rows: Json[]): string[] {
  const input = sum(rows, count('input_tokens'));
  const cached = sum(rows, count('cached_tokens', 'input_tokens'));
  const output = sum(rows, count('output_tokens'));
  const spend = sum(rows, spent);
  const plan = spend === 0 && sum(rows, unpriced) === 0;
  const tokens = input === undefined || output === undefined ? undefined : input + output;
  const whole = (value: number | undefined) => value?.toLocaleString('en-US') ?? UNKNOWN;
  return [
    modelName(model),
    whole(sum(rows, calls)),
    whole(sum(rows, failed)),
    whole(input),
    input && cached !== undefined ? pct((100 * cached) / input) : UNKNOWN,
    whole(output),
    plan ? PLAN : spend === undefined ? UNKNOWN : dollars(spend),
    !tokens || spend === undefined ? UNKNOWN : plan ? PLAN : dollars((1_000_000 * spend) / tokens),
  ];
}

function usage(found: Read, old: string | undefined, now: Date): string {
  const about = '<p class="note">Every language model we use: what it cost, what it wrote, and how good that was.</p>';
  const problem = found.problem ?? old;
  if (problem) return about + verdict(problem, 'unknown');
  const { used, left } = pick(found.rows, now);
  const leftOut = left.length ? `<p class="note">Left out: ${html(left.join('; '))}.</p>` : '';
  const newest = found.rows.find((row) => isTotal(row) && text(row.day) === used[0]);
  if (newest === undefined)
    return about + verdict('The model usage table has no complete day that can be used.', 'unknown') + leftOut;
  const { work, note } = splitProbes(found.rows.filter((row) => isDetail(row) && used.includes(text(row.day))));
  const models = [...Map.groupBy(work, (row) => modelKey(row) || 'unknown')]
    .map(([model, rows]) => ({ model, rows, calls: sum(rows, calls) ?? 0 }))
    .filter((one) => one.calls > 0)
    .sort((a, b) => b.calls - a.calls);
  return [
    about,
    heading(`What each model used and cost, last ${used.length} complete day${used.length === 1 ? '' : 's'}`),
    table(
      ['Model', 'Calls', 'Failed', 'Input', 'Share from cache', 'Output', 'Spend', 'Spend per 1M tokens'],
      models.map(({ model, rows }) => ({ cells: cells(model, rows) })),
      'No model calls on these days, test calls aside.',
    ),
    note,
    `<p class="note">The newest day used is ${html(usageDay(newest, now).said)}.</p>`,
    leftOut,
  ].join('');
}

/** The two records are judged apart, so one that can't be used never hides the other. */
export function page(found: Read, record: Json, now: Date): string {
  const { value, problem } = fresh(record, now, SHIPRU_MAX_MS, 'Shipru record', { rows: 'list' });
  const rows = list(value.rows);
  const work = problem
    ? problems([`Finished work and reviews are not known. ${problem}`])
    : finished(rows, now) + writers(rows, now) + reviewers(rows, now);
  const old = stale({ generated_utc: found.written }, now, DAILY_MAX_MS, 'model usage table');
  const who = found.problem ? '' : callers(old ? [] : found.rows);
  return usage(found, old, now) + who + work;
}
