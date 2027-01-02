/**
 * Models: what each language model used and cost over the last complete usage days, from the router's daily usage
 * table. A figure is the sum of every row of its model, or it is not known: never a sum of a part. Below it, who
 * uses which model, and from Shipru's record what each writer's finished work cost, how often it passes its first
 * review and how strict each reviewer is. Above them stands what the data science agent makes of these figures.
 */
import { heading, pct, problems, table, usageDay, usageEnd, verdict } from './blocks.ts';
import { callers, modelKey, modelName, splitProbes } from './callers.ts';
import { pacific } from './cycle.ts';
import { finished } from './finished.ts';
import { html } from './page.ts';
import { dollars, isCount } from './price.ts';
import { DAILY_MAX_MS, fresh, instant, type Json, list, num, stale, text, time } from './record.ts';
import { reviewers } from './reviewers.ts';
import { DAY, isDetail, isTotal, type Read } from './router.ts';
import { SHIPRU_MAX_MS } from './shipru.ts';
import { late, literal, type Read as Wiki } from './wiki.ts';
import { writers } from './writers.ts';

const ABOUT = '<p class="note">Every language model we use: what it cost, what it wrote, and how good that was.</p>';
const ADVICE = 'experts/neo/models.md';
/** Advice whose page was last changed longer ago than this may no longer fit the figures. */
const ADVICE_DAYS = 10;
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

export type AppDay = { day: string; calls: string; spend: string };

/**
 * One app's calls and spend on the newest day this page can use, by this page's own rules (a fresh table, a complete
 * day whose rows add up to every total, spend only where every call is priced), so the two pages never disagree.
 */
export function appDay(found: Read, app: string, now: Date): AppDay | undefined {
  if (found.problem || stale({ generated_utc: found.written }, now, DAILY_MAX_MS, 'model usage table'))
    return undefined;
  const day = pick(found.rows, now).used[0];
  if (day === undefined) return undefined;
  const mine = found.rows.filter(
    (row) => isDetail(row) && text(row.day) === day && text(row.app).toLowerCase() === app.toLowerCase(),
  );
  const spend = sum(mine, spent);
  const plan = spend === 0 && sum(mine, unpriced) === 0 && mine.length > 0;
  return {
    day,
    calls: sum(mine, calls)?.toLocaleString('en-US') ?? UNKNOWN,
    spend: plan ? PLAN : spend === undefined ? UNKNOWN : dollars(spend),
  };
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
  const problem = found.problem ?? old;
  if (problem) return verdict(problem, 'unknown');
  const { used, left } = pick(found.rows, now);
  const leftOut = left.length ? `<p class="note">Left out: ${html(left.join('; '))}.</p>` : '';
  const newest = found.rows.find((row) => isTotal(row) && text(row.day) === used[0]);
  if (newest === undefined)
    return verdict('The model usage table has no complete day that can be used.', 'unknown') + leftOut;
  const { work, note } = splitProbes(found.rows.filter((row) => isDetail(row) && used.includes(text(row.day))));
  const models = [...Map.groupBy(work, (row) => modelKey(row) || 'unknown')]
    .map(([model, rows]) => ({ model, rows, calls: sum(rows, calls) ?? 0 }))
    .filter((one) => one.calls > 0)
    .sort((a, b) => b.calls - a.calls);
  return [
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

/** The data science agent's own words, as the Wiki page shows them, and how old they are. */
function advice(wiki: Wiki, now: Date): string {
  const title = heading('What to use for what');
  const unknown = (why: string) => title + problems([`Neo's advice is not known. ${why}`]);
  if ('problem' in wiki) return unknown(wiki.problem);
  const old = late(wiki.made, now);
  if (old) return unknown(`The wiki is out of date: ${old}.`);
  const written = wiki.pages.get(ADVICE);
  if (!written) return `${title}<p>Neo hasn't written this yet.</p>`;
  const at = instant(written.updated) ?? midnight(written.updated);
  // A date alone is that day; a moment is on its Pacific day.
  const day = at === undefined || DAY.test(written.updated) ? at : midnight(pacific(at));
  const age = (Number(midnight(pacific(now))) - (day ?? 0)) / 86_400_000;
  const date = new Date(day ?? 0).toLocaleString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  // A day ahead of the Pacific one can be today's elsewhere; more than that is no date to trust.
  const said = day === undefined || age < -1 ? 'date not known' : `updated ${date}`;
  const doubt = day !== undefined && age > ADVICE_DAYS ? ', may be out of date' : '';
  return `${title}<p class="note">Written by Neo, ${said}${doubt}</p>${literal(written)}`;
}

/** The three records are judged apart, so one that can't be used never hides the others. */
export function page(found: Read, record: Json, wiki: Wiki, now: Date): string {
  const { value, problem } = fresh(record, now, SHIPRU_MAX_MS, 'Shipru record', { rows: 'list' });
  const rows = list(value.rows);
  const work = problem
    ? problems([`Finished work and reviews are not known. ${problem}`])
    : finished(rows, now) + writers(rows, now) + reviewers(rows, now);
  const old = stale({ generated_utc: found.written }, now, DAILY_MAX_MS, 'model usage table');
  const who = found.problem ? '' : callers(old ? [] : found.rows);
  return ABOUT + advice(wiki, now) + usage(found, old, now) + who + work;
}
