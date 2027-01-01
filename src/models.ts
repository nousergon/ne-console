/**
 * Models: how much of each plan is used, and what each model used and cost over the last seven complete usage days.
 * Reads the Router page's records and the plans' meters.
 */
import { heading, type Tile, table, top, usageDay } from './blocks.ts';
import { callers, failures, millions, modelKey, modelName, splitProbes, UNCOUNTED, usage } from './callers.ts';
import { checkedSummary, dollars, isCount } from './price.ts';
import { clock, type Json, num, text } from './record.ts';
import { type Read, usable } from './router.ts';
import { type Meters, weekly } from './usage.ts';

const DAYS = 7;

function byModel(rows: Json[]) {
  return [...Map.groupBy(rows, modelKey)]
    .map(([key, group]) => {
      const used = usage(group);
      const { calls, failed, price, plan, spend } = checkedSummary(group);
      // Failed calls that cost nothing may lack token counts; any other call without one would make a ratio wrong.
      const { all, cached, output } = usage(
        group.filter((row) => row.calls_failed !== row.calls || num(row.spend_usd) || isCount(row.input_tokens)),
      );
      const fromCache =
        all.missing || cached.missing ? 'not known' : all.sum ? `${Math.round((100 * cached.sum) / all.sum)}%` : '–';
      const tokens = all.sum + output.sum;
      const perMillion = plan
        ? 'in the plan'
        : spend === undefined || all.missing || output.missing
          ? 'not known'
          : tokens
            ? dollars((spend * 1_000_000) / tokens)
            : '–';
      return { key, used, fromCache, calls, failed, price, perMillion };
    })
    .filter((row) => row.calls !== 0)
    .sort((a, b) => b.used.all.sum - a.used.all.sum || (b.calls ?? 0) - (a.calls ?? 0));
}

export function page(found: Read, plans: Meters, now: Date): string {
  const { problem: unusable, complete, days: all, details } = usable(found, now);
  const days = all.slice(-DAYS);
  const problem = unusable ?? (days.length ? undefined : 'The model usage table has no complete day.');
  const period = unusable
    ? 'complete days not known'
    : `last ${days.length} complete day${days.length === 1 ? '' : 's'}`;
  // One total a day, should the table hold a day twice.
  const totals = days.map((day) => complete.find((row) => row.day === day) ?? {});
  const sum = (field: string): number | undefined =>
    problem
      ? undefined
      : totals.reduce<number | undefined>((total, row) => {
          const value = num(row[field]);
          const valid = field === 'spend_usd' ? value !== undefined && value >= 0 : isCount(value);
          return total === undefined || value === undefined || !valid ? undefined : total + value;
        }, 0);
  const calls = sum('calls');
  const recorded = sum('spend_usd');
  const unpriced = sum('calls_unpriced');
  const counted = calls !== undefined && recorded !== undefined && unpriced !== undefined;
  // The number itself says what it leaves out: the list of tiles shows no notes.
  const spend =
    counted && unpriced < calls ? `${dollars(recorded)}${unpriced ? ` + ${unpriced} unpriced` : ''}` : 'not known';
  const recent = details.filter((row) => days.includes(text(row.day)));
  // Test calls are in the day's total, so they count here too.
  const partial = days.filter((day, at) => {
    const found = checkedSummary(recent.filter((row) => row.day === day)).calls;
    return found === undefined || found !== totals[at]?.calls;
  }).length;
  const gap = partial
    ? `The calls by model do not add up to the day's total on ${partial} of ${days.length} days, so the tables may leave calls out.`
    : undefined;
  const short = days.length < DAYS ? `only ${days.length} complete; ` : '';
  const numbers: Tile[] = [
    ...plans.map(({ name, found: meter }): Tile => {
      const { used, resets, problem } = weekly(meter, now, name);
      return {
        label: `${name} week used`,
        value: used === undefined ? 'not known' : `${Math.round(used)}%`,
        note: problem ?? `resets ${clock(resets)}`,
      };
    }),
    {
      label: 'Spend, last 7 complete days',
      value: spend,
      note:
        problem ??
        (!counted
          ? 'A complete day lacks its spend, its calls or its calls without a price.'
          : spend === 'not known'
            ? 'No call has a price.'
            : `${short}test calls included`),
    },
    {
      label: 'Model calls, last 7 complete days',
      value: calls === undefined ? 'not known' : String(calls),
      note: problem ?? (calls === undefined ? 'A complete day has no call count.' : `${short}test calls included`),
    },
  ];
  const newest = usageDay(complete.at(-1) ?? {}, now);
  const said = problem
    ? 'What the models used and cost is not known.'
    : `${days.length} complete day${days.length === 1 ? '' : 's'} up to ${newest.said}: ${calls ?? '–'} model calls, spend ${spend}.`;
  const models = byModel(splitProbes(recent).work);
  return [
    '<p class="note">Every language model we use: what it cost, what it wrote, and how good that was.</p>',
    top(said, problem || newest.late ? 'unknown' : 'plain', numbers, { problems: [problem, gap] }),
    heading(`What each model used and cost, ${period}`),
    table(
      ['Model', 'Calls', 'Failed', 'Input', 'Share from cache', 'Output', 'Spend', 'Spend per 1M tokens'],
      models.map(({ key, used, fromCache, calls, failed, price, perMillion }) => ({
        cells: [
          modelName(key),
          String(calls ?? 'not known'),
          failures(failed, calls),
          millions(used.all),
          fromCache,
          millions(used.output),
          price,
          perMillion,
        ],
        ...(calls !== undefined && calls >= 5 && failed === calls ? { tone: 'bad' as const } : {}),
      })),
      problem || gap ? `Not known: ${problem ?? gap}` : 'No usage by model available.',
    ),
    models.some((row) => row.used.missing) ? UNCOUNTED : '',
    callers(recent, period, problem ?? gap),
  ].join('');
}
