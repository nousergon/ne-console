/**
 * Costs: will the month end inside its budget, which lines are over, how much of each subscription's week is used,
 * and how many paid CI minutes today will take. Reads the cost ledger's table and the same-day Actions pace record.
 */
import { plain, type Signal, type Tile, type Tone, table, top, usd, verdict, worst } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { DAILY_MAX_MS, fresh, type Json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The cost ledger's table: one row per line, `total` first. */
export const COSTS = 'ops/checks/cost_ledger/table.json';
/** Today's paid Actions minutes so far and projected, against the record's own daily cap. */
export const MINUTES = 'ops/checks/gha-billing-daily/pace.json';
/** Verdicts that need someone, as the ledger words them. */
const OVER = new Set(['Over budget now', 'Going over']);
/** Every line verdict the ledger writes; any other is not read as fine. */
const KNOWN_VERDICTS = new Set([...OVER, 'On track', 'No budget', 'Stale data']);
/** The ledger is rebuilt through the day; past this it is out of date. */
export const LEDGER_MAX_MS = 6 * 3_600_000;
/** The minutes pace is rewritten only when the day's billed minutes change, so a quiet day is not an old record. */
const MINUTES_MAX_MS = DAILY_MAX_MS;

export type Read = { ledger: Json; minutes: Json; problem?: string };

const json = async (s3: S3, key: string): Promise<Json> => {
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
};

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { ledger: {}, minutes: {}, problem: 'No records bucket is set.' };
  const [ledger, minutes] = await Promise.all([json(s3, COSTS), json(s3, MINUTES)]);
  return list(ledger.rows).length
    ? { ledger, minutes }
    : { ledger, minutes, problem: 'The cost ledger could not be read.' };
}

const daysIn = (period: string): number => {
  const [year, month] = period.split('-').map(Number);
  return year && month ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 30;
};

export function page(found: Read, now: Date): string {
  if (found.problem) return verdict(found.problem, 'unknown');
  // An old ledger or minutes record is not used at all: its numbers read as not known, with the reason shown.
  const ledger = fresh(found.ledger, now, LEDGER_MAX_MS, 'cost ledger', { rows: 'list' });
  const minutesRead = fresh(found.minutes, now, MINUTES_MAX_MS, 'CI minutes record', { so_far_minutes: 'number' });
  const rows = list(ledger.value.rows);
  const total = rows.find((row) => row.line_id === 'total') ?? {};
  const spent = num(total.mtd_usd);
  const budget = num(total.budget_usd);
  const forecast = num(total.forecast_usd);
  const period = text(total.billing_period);
  const over = rows.filter((row) => row.line_id !== 'total' && OVER.has(text(row.verdict)));
  const staleLines = rows.filter((row) => text(row.verdict) === 'Stale data');
  // A line verdict the page does not know is not read as fine.
  const strange = rows.filter((row) => row.line_id !== 'total' && !KNOWN_VERDICTS.has(text(row.verdict)));
  // The pace is rewritten only when minutes change: yesterday's record can be young enough and still not be today's.
  const today = now.toISOString().slice(0, 10);
  const notToday = minutesRead.problem === undefined && text(minutesRead.value.day) !== today;
  const minutes = notToday ? {} : minutesRead.value;
  const minutesProblem =
    minutesRead.problem ??
    (notToday
      ? `The CI minutes record is for ${text(minutesRead.value.day) || 'an unknown day'}, not today.`
      : undefined);
  const cap = num(minutes.daily_cap);
  const projected = num(minutes.projected_billed_minutes);
  const heading = forecast !== undefined && budget !== undefined && forecast > budget;
  // The month is known only from a current ledger that gives spend, budget and forecast.
  const known = spent !== undefined && budget !== undefined && forecast !== undefined;
  const minutesOver = projected !== undefined && cap !== undefined && projected > cap;
  // A line over budget now is bad; a line on stale data leaves the month not known (blocks.ts worst).
  const overNow = rows.some((row) => row.line_id !== 'total' && text(row.verdict) === 'Over budget now');
  const tone: Tone = worst(
    heading || overNow ? 'bad' : !known ? 'unknown' : 'good',
    over.length || staleLines.length || strange.length ? 'unknown' : 'good',
    projected === undefined || cap === undefined ? 'unknown' : minutesOver ? 'bad' : 'good',
  );
  const month = known
    ? `${period || 'This month'}: ${usd(spent)} spent of ${usd(budget)}, heading for ${usd(forecast)}${heading ? ', over budget' : ''}; ${over.length} line${over.length === 1 ? '' : 's'} over or going over`
    : `This month's spend is not known`;
  const said = `${month}; ${num(minutes.so_far_minutes) ?? '–'} paid CI minutes today across the whole organisation, heading for ${projected ?? '–'} of ${cap ?? '–'}.`;
  const usage = list(ledger.value.usage).map((row) => {
    const points = Object.entries(object(row.used_pct)).filter(([, value]) => typeof value === 'number');
    return { label: text(row.label) || text(row.model), used: num(points.at(-1)?.[1]), resets: text(row.week_resets) };
  });
  const numbers: Tile[] = [
    {
      label: 'Spent this month',
      value: usd(spent),
      note: `${spent !== undefined && budget ? Math.round((100 * spent) / budget) : '–'}% of ${usd(budget)}`,
      tone: spent === undefined || budget === undefined ? 'unknown' : spent > budget ? 'bad' : 'plain',
    },
    {
      label: 'Month heading for',
      value: usd(forecast),
      note: `budget ${usd(budget)}`,
      tone: !known ? 'unknown' : heading ? 'bad' : 'good',
    },
    {
      label: 'Lines over or going over',
      value: ledger.problem ? '–' : String(over.length),
      note: ledger.problem ? 'the ledger is not current' : `${staleLines.length} on stale data`,
      tone: ledger.problem ? 'unknown' : over.length ? 'bad' : 'good',
    },
    {
      label: 'Paid CI minutes today, whole organisation',
      value: String(num(minutes.so_far_minutes) ?? '–'),
      note: `heading for ${projected ?? '–'}; cap ${cap ?? '–'}`,
      tone: projected === undefined || cap === undefined ? 'unknown' : minutesOver ? 'bad' : 'good',
    },
    ...usage.map(
      (row): Tile => ({
        label: `${row.label} week used`,
        value: row.used === undefined ? '–' : `${row.used}%`,
        note: `resets ${row.resets}`,
      }),
    ),
  ];
  const trend = Object.entries(object(total.mtd_trend))
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    .sort(([a], [b]) => a.localeCompare(b));
  const length = daysIn(period);
  const chart = line('Spent this month against the budget’s even pace, in dollars', [
    { name: 'Spent', points: trend },
    {
      name: 'Budget pace',
      points: budget === undefined ? [] : trend.map(([day]) => [day, (budget * Number(day.slice(8))) / length]),
      colour: '#9ca3af',
    },
  ]);
  const lines = table(
    ['Line', 'Spent', 'Budget', 'Heading for', 'State'],
    rows
      .filter((row) => row.line_id !== 'total' && ((num(row.mtd_usd) ?? 0) >= 1 || OVER.has(text(row.verdict))))
      .sort(
        (a, b) =>
          Number(OVER.has(text(b.verdict))) - Number(OVER.has(text(a.verdict))) ||
          (num(b.mtd_usd) ?? 0) - (num(a.mtd_usd) ?? 0),
      )
      .map((row) => ({
        cells: [
          plain(text(row.service)),
          usd(num(row.mtd_usd)),
          usd(num(row.budget_usd)),
          usd(num(row.forecast_usd)),
          text(row.verdict),
        ],
        ...(OVER.has(text(row.verdict)) ? { tone: 'bad' as const } : {}),
      })),
    ledger.problem ? 'Not known: the cost ledger is not current.' : 'No line has spent a dollar this month.',
  );
  return [
    top(said, tone, numbers, {
      problems: [ledger.problem, minutesProblem],
      signals: [
        ...staleLines.map((row): Signal => [`${text(row.service) || text(row.line_id)} (stale data)`, 'unknown']),
        ...strange.map(
          (row): Signal => [`${text(row.service) || text(row.line_id)} (verdict "${text(row.verdict)}")`, 'unknown'],
        ),
      ],
    }),
    `<div class="charts">${chart}</div>`,
    `<h2>Lines with a dollar or more this month</h2>${lines}`,
    text(total.note) ? `<p class="note">${html(text(total.note))}</p>` : '',
  ].join('');
}
