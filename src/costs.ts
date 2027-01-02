/**
 * Costs: will the month end inside its budget, which lines are over, how much of each subscription's week is used,
 * and how many paid GitHub Actions minutes today will take. Reads the cost ledger's table and the Actions meter's records.
 */
import { plain, type Signal, type Tile, type Tone, table, top, usd, worst } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { fresh, instant, type Json, json, list, missing, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The cost ledger's table: one row per line, `total` first. */
export const COSTS = 'ops/checks/cost_ledger/table.json';
export const HEALTH = 'ops/checks/cost_ledger/health.json';
export const MONTHLY = 'ops/checks/cost_ledger/monthly/';
/** The Actions meter: today's paid minutes by repository, projected against the record's own daily cap. */
export const MINUTES = 'ops/checks/actions-workflows/today.json';
/**
 * The new cost ledger's shadow table: until the live ledger's rows carry the credit split, the page reads only that
 * split from it, to say how much of a gross figure was cash.
 */
export const SHADOW = 'ops/checks/cost_ledger/shadow/table.json';
/** The meter's check: its findings say which day or repository is past its own cap, in its own words. */
export const MINUTES_CHECK = 'ops/checks/actions-workflows/latest.json';
/** Verdicts that need someone, as the ledger words them. */
const OVER = new Set(['Over budget now', 'Going over']);
/** Every line verdict the ledger writes; any other is not read as fine. */
const KNOWN_VERDICTS = new Set([...OVER, 'On track', 'No budget', 'Stale data']);
/** The ledger is rebuilt through the day; past this it is out of date. */
export const LEDGER_MAX_MS = 6 * 3_600_000;
/** The meter writes every two hours; three missed runs make its figures out of date. */
const MINUTES_MAX_MS = 6 * 3_600_000;

const MONTH = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
type Closed = { month: string; record: Json };

async function closedMonths(s3: S3): Promise<Closed[]> {
  const keys = (await s3.list(MONTHLY).catch(() => []))
    .map(({ key }) => key.slice(MONTHLY.length))
    .filter((name) => name.endsWith('.json') && MONTH.test(name.slice(0, -5)))
    .sort()
    .reverse()
    .slice(0, 24);
  return Promise.all(keys.map(async (name) => ({ month: name.slice(0, 7), record: await json(s3, MONTHLY + name) })));
}

export type Read = {
  closed?: Closed[];
  ledger: Json;
  minutes: Json;
  minutesCheck?: Json;
  shadow?: Json;
  health?: Json;
  problem?: string;
};

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { ledger: {}, minutes: {}, problem: 'No records bucket is set.' };
  const [ledger, minutes, minutesCheck, shadow, health, closed] = await Promise.all([
    json(s3, COSTS),
    json(s3, MINUTES),
    json(s3, MINUTES_CHECK),
    json(s3, SHADOW),
    json(s3, HEALTH),
    closedMonths(s3),
  ]);
  return list(ledger.rows).length
    ? { ledger, minutes, minutesCheck, shadow, health, closed }
    : { ledger, minutes, minutesCheck, shadow, health, closed, problem: 'The cost ledger could not be read.' };
}

function billProblem(health: Json, now: Date): string | undefined {
  if (!Object.keys(health).length) return 'The AWS bill check could not be read.';
  // Only generated_utc sets the 24-hour limit, regardless of the ledger's cadence.
  const at = instant(health.generated_utc);
  if (at === undefined || at > now.getTime()) return 'The AWS bill check has no valid generated_utc.';
  if (now.getTime() - at > 24 * 3_600_000) return 'The AWS bill check is out of date.';
  if (health.reconciliation !== 'pass' && health.reconciliation !== 'fail')
    return 'The AWS bill check has no valid reconciliation.';
  return missing(
    health,
    { aws_ledger_usd: 'number', aws_reference_usd: 'number', aws_gap_usd: 'number' },
    'AWS bill check',
  );
}

const daysIn = (period: string): number => {
  const [year, month] = period.split('-').map(Number);
  return year && month ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 30;
};

/**
 * The lines whose spend above is gross, part of it paid by a prepaid credit: what the credit paid and the cash. The
 * live ledger's rows carry that split after the switch; until then it comes from the new ledger's shadow table, and
 * an old or unread one says that the cash spent is not known, never nothing.
 */
function credits(live: Json[], shadow: Json, now: Date): string {
  const liveSplit = live.some((row) => num(row.credit_usd) !== undefined);
  const read = liveSplit ? undefined : fresh(shadow, now, LEDGER_MAX_MS, 'new cost ledger', { rows: 'list' });
  if (read?.problem)
    return `<p class="note">${html(`The figures below are before any prepaid credit; what a credit paid, and so the cash spent, is not known: ${read.problem}`)}</p>`;
  const paid = (liveSplit ? live : list(read?.value.rows)).filter(
    (row) => row.line_id !== 'total' && (num(row.credit_usd) ?? 0) >= 1,
  );
  if (!paid.length) return '';
  const said = paid
    .map(
      (row) =>
        `${lineName(row)}: ${usd(num(row.gross_mtd_usd))} is use before credit; ${usd(num(row.credit_usd))} of it was paid by a prepaid credit, so the cash spent is ${usd(num(row.mtd_usd))}`,
    )
    .join('. ');
  const until = liveSplit
    ? ''
    : ' The table shows the figure before credit until the new cost ledger takes over on 12-31.';
  return `<p class="note">${html(`${said}.${until}`)}</p>`;
}

function largest(record: Json): string {
  const lines = Object.entries(object(record.by_service));
  if (
    Array.isArray(record.by_service) ||
    !lines.length ||
    lines.some(([name, value]) => !name.trim() || num(value) === undefined)
  )
    return 'Not known';
  return lines
    .sort(([, a], [, b]) => Number(b) - Number(a))
    .slice(0, 3)
    .map(([name, value]) => `${name} ${usd(num(value))}`)
    .join(', ');
}

function history(months: Closed[]): string {
  const rows = months.map(({ month, record }) => {
    const total = num(record.total);
    const problem = !Object.keys(record).length
      ? 'the record could not be read'
      : total === undefined
        ? 'the record has no numeric total'
        : record.billing_period !== undefined && record.billing_period !== month
          ? 'the billing period does not match the month'
          : undefined;
    return { cells: problem ? [month, `Not known: ${problem}`, '–'] : [month, usd(total), largest(record)], problem };
  });
  const none = 'Not known: no closed month can be read';
  return `<h2>Closed months</h2>${rows.length && rows.every((row) => row.problem) ? `<p>${html(none)}</p>` : ''}${table(
    ['Month', 'Total', 'Largest three lines'],
    rows,
    none,
  )}`;
}

/** Today's paid GitHub Actions minutes, only from a current record of today (a UTC day); otherwise why not. */
export function actionsToday(found: Json, now: Date) {
  const minutesRead = fresh(found, now, MINUTES_MAX_MS, 'GitHub Actions minutes record', {
    total_minutes: 'number',
    daily_cap: 'number',
    repositories: 'list',
  });
  // The meter counts a UTC day: a record from before midnight is young enough and still not today's.
  const today = now.toISOString().slice(0, 10);
  const notToday =
    minutesRead.problem === undefined && text(object(minutesRead.value.window).start).slice(0, 10) !== today;
  const minutes = notToday ? {} : minutesRead.value;
  const minutesProblem =
    minutesRead.problem ??
    (notToday
      ? `The GitHub Actions minutes record is for ${text(object(minutesRead.value.window).start).slice(0, 10) || 'an unknown day'}, not today.`
      : undefined);
  const cap = num(minutes.daily_cap);
  const projected = num(minutes.projected_minutes);
  // In the first hour of a UTC day the meter counts but projects nothing yet, and says so with null. The count itself
  // is then what is held against the cap. An incomplete count has no projection either and stays unknown.
  const early = minutes.complete === true && minutes.projected_minutes === null;
  const judged = projected ?? (early ? num(minutes.total_minutes) : undefined);
  const headingFor = early ? 'too early in the day to project' : `heading for ${projected ?? '–'}`;
  // An incomplete count is a floor: said as "at least", never as the figure.
  const soFar =
    num(minutes.total_minutes) === undefined
      ? '–'
      : `${minutes.complete === true ? '' : 'at least '}${num(minutes.total_minutes)}`;
  return {
    minutes,
    problem: minutesProblem,
    cap,
    projected,
    judged,
    headingFor,
    soFar,
    used: num(minutes.total_minutes),
  };
}

const hasSpend = (row: Json): row is Json & { mtd_usd: number } => num(row.mtd_usd) !== undefined;
const lineName = (row: Json) => text(row.service) || text(row.line_id);
const verdictWords = (row: Json) => text(row.verdict).replace(/[_-]+/g, ' ').trim().toLowerCase();

/** A current ledger can have a subtotal marked unavailable or no AWS rows yet. */
export function missingAws(rows: Json[], total: Json, now: Date) {
  const period = now.toISOString().slice(0, 7);
  if (total.line_id !== 'total' || total.mtd_usd != null || total.billing_period !== period) return;
  for (const row of rows) {
    const aws =
      row.line_id === 'aws-subtotal' || text(row.provider).toLowerCase() === 'aws' || row.service === 'AWS (subtotal)';
    if (!aws) continue;
    if (row.billing_period !== undefined && row.billing_period !== period) {
      if (!MONTH.test(text(row.billing_period))) return;
      continue;
    }
    if (row.mtd_usd != null || verdictWords(row) !== 'spend unavailable') return;
  }
  const early = now.getUTCDate() <= 2;
  const month = now.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const reason = early
    ? `${month}'s first AWS figures arrive on the 2nd or 3rd; until then this month's spend is not known`
    : `This month's spend is not known because the AWS export has no figures for ${month}`;
  return { early, reason };
}

export function page(found: Read, now: Date): string {
  const closed = history(found.closed ?? []);
  const health = found.health ?? {};
  const bill = billProblem(health, now);
  const matches = health.reconciliation === 'pass';
  const billTile: Tile = {
    label: 'Matches the AWS bill',
    value: bill ? 'not known' : matches ? 'yes' : 'no',
    note:
      bill ??
      `ledger ${usd(num(health.aws_ledger_usd))}, AWS ${usd(num(health.aws_reference_usd))}, gap ${usd(num(health.aws_gap_usd))}`,
    tone: bill ? 'unknown' : matches ? 'good' : 'bad',
  };
  if (found.problem) return top(found.problem, 'unknown', [billTile]) + closed;
  // An old ledger or minutes record is not used at all: its numbers read as not known, with the reason shown.
  const ledger = fresh(found.ledger, now, LEDGER_MAX_MS, 'cost ledger', { rows: 'list' });
  // The check's findings name what is past its cap; only a current check's words are shown.
  const minutesCheck = fresh(found.minutesCheck ?? {}, now, MINUTES_MAX_MS, 'GitHub Actions minutes check', {
    findings: 'list',
  });
  // Each finding names the day or repository it is about, so it is never read as today's figure.
  const capped = list(minutesCheck.value.findings).map((one) => {
    const [kind, name] = text(one.key).split(':');
    const about =
      kind === 'day'
        ? `Paid GitHub Actions minutes on ${name}`
        : kind === 'repo'
          ? `Paid GitHub Actions minutes of ${name}, last settled day`
          : text(one.key);
    return `${about}: ${text(one.detail).replace(/(\d+) jobs not finished after the settle time/, '$1 CI job(s) still unfinished, so the total may rise')}.`;
  });
  // A check that is not ok and names no finding still says something is wrong.
  const checkStatus = text(minutesCheck.value.status);
  const checkSilent =
    minutesCheck.problem === undefined && checkStatus !== 'ok' && capped.length === 0
      ? `The GitHub Actions minutes check says ${checkStatus || 'nothing'} and names no finding.`
      : undefined;
  const rows = list(ledger.value.rows);
  const total = rows.find((row) => row.line_id === 'total') ?? {};
  const spent = num(total.mtd_usd);
  const budget = num(total.budget_usd);
  const forecast = num(total.forecast_usd);
  const period = text(total.billing_period);
  const items = rows.filter((row) => row.line_id !== 'total');
  const measured = items.filter(hasSpend);
  const unknownSpend = items.filter((row) => !hasSpend(row));
  const over = items.filter((row) => OVER.has(text(row.verdict)));
  const staleLines = rows.filter((row) => text(row.verdict) === 'Stale data');
  // A line that spends with no budget cannot be judged, so it leaves the month not known; at $0 there is nothing to judge.
  // Lines with no budget that have spent nothing are named, so a reader sees why they are not judged.
  const noBudget = measured.filter((row) => text(row.verdict) === 'No budget');
  const idle = noBudget.filter((row) => row.mtd_usd === 0).map(lineName);
  const unbudgeted = noBudget.filter((row) => row.mtd_usd > 0);
  // A line verdict the page does not know is not read as fine.
  const strange = items.filter((row) => !KNOWN_VERDICTS.has(text(row.verdict)));
  const { minutes, problem: minutesProblem, cap, soFar, judged, headingFor } = actionsToday(found.minutes, now);
  const heading = forecast !== undefined && budget !== undefined && forecast > budget;
  // The month is known only from a current ledger that gives spend, budget and forecast.
  const known = spent !== undefined && budget !== undefined && forecast !== undefined;
  const minutesOver = judged !== undefined && cap !== undefined && judged > cap;
  // A line over budget now is bad; a line on stale data leaves the month not known (blocks.ts worst).
  const overNow = items.some((row) => text(row.verdict) === 'Over budget now');
  const tone: Tone = worst(
    heading || overNow ? 'bad' : !known ? 'unknown' : 'good',
    over.length || staleLines.length || strange.length || unbudgeted.length || unknownSpend.length ? 'unknown' : 'good',
    judged === undefined || cap === undefined ? 'unknown' : minutesOver ? 'bad' : 'good',
  );
  const aws = missingAws(rows, total, now);
  const month = known
    ? `${period || 'This month'}: ${usd(spent)} spent of ${usd(budget)}, heading for ${usd(forecast)}${heading ? ', over budget' : ''}; ${over.length} line${over.length === 1 ? '' : 's'} over or going over`
    : (aws?.reason ?? `This month's spend is not known`);
  const said = aws?.early
    ? `${month}.`
    : `${month}; ${soFar} paid GitHub Actions minutes today across the whole organisation, ${headingFor}; the cap is ${cap ?? '–'}.`;
  const usage = list(ledger.value.usage).map((row) => {
    const points = Object.entries(object(row.used_pct)).filter(([, value]) => typeof value === 'number');
    return { label: text(row.label) || text(row.model), used: num(points.at(-1)?.[1]), resets: text(row.week_resets) };
  });
  const numbers: Tile[] = [
    {
      label: 'Spent this month',
      value: spent === undefined ? 'not known' : usd(spent),
      note: `${spent !== undefined && budget ? Math.round((100 * spent) / budget) : '–'}% of ${usd(budget)}`,
      tone: spent === undefined || budget === undefined ? 'unknown' : spent > budget ? 'bad' : 'plain',
    },
    {
      label: 'Month heading for',
      value: forecast === undefined ? 'not known' : usd(forecast),
      note: `budget ${usd(budget)}`,
      tone: !known ? 'unknown' : heading ? 'bad' : 'good',
    },
    {
      label: 'Lines over or going over',
      value: ledger.problem ? '–' : String(over.length),
      note: ledger.problem ? 'the ledger is not current' : `${staleLines.length} on stale data`,
      tone: ledger.problem ? 'unknown' : over.length ? 'bad' : 'good',
    },
    billTile,
    {
      label: 'Paid GitHub Actions minutes today, whole organisation',
      value: soFar,
      note: `${headingFor}; cap ${cap ?? '–'}; their dollars are the GitHub (org) line`,
      tone: judged === undefined || cap === undefined ? 'unknown' : minutesOver ? 'bad' : 'good',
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
  const ranked = measured
    .filter((row) => row.mtd_usd >= 1 || OVER.has(text(row.verdict)))
    .sort((a, b) => Number(OVER.has(text(b.verdict))) - Number(OVER.has(text(a.verdict))) || b.mtd_usd - a.mtd_usd);
  const lines = table(
    ['Line', 'Spent', 'Budget', 'Heading for', 'State'],
    [...ranked, ...unknownSpend].map((row) => ({
      cells: [
        plain(hasSpend(row) ? text(row.service) : lineName(row)),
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
      problems: [ledger.problem, minutesProblem, minutesCheck.problem ?? checkSilent, ...capped],
      summarizeUnknown: aws?.early === true,
      signals: [
        ...staleLines.map((row): Signal => [`${lineName(row)} (stale data)`, 'unknown']),
        ...unbudgeted.map((row): Signal => [`${lineName(row)} (spends with no budget)`, 'unknown']),
        ...strange.map((row): Signal => [`${lineName(row)} (${verdictWords(row) || 'state not known'})`, 'unknown']),
      ],
    }),
    '<p class="note">What the month costs against its budget, line by line, and how many paid GitHub Actions minutes today will take. A red line is over or heading over its budget; the owner of that line cuts it or asks for a bigger budget.</p>',
    `<div class="charts">${chart}</div>`,
    `<h2>Lines${unknownSpend.length ? '' : ' with a dollar or more'} this month</h2>${lines}`,
    credits(rows, found.shadow ?? {}, now),
    idle.length
      ? `<p>Not judged, with no budget and nothing spent this month: ${html(idle.join(', '))}. A line that spends with no budget makes the month not known.</p>`
      : '',
    unknownSpend.length && !aws?.early ? `<p>Spend not known: ${html(unknownSpend.map(lineName).join(', '))}.</p>` : '',
    closed,
    `<h2>Paid GitHub Actions minutes today, by repository</h2><p class="note">Private repositories only: public ones run free. Minutes past the month's free allowance are billed in the GitHub (org) line above.</p>${table(
      ['Repository', 'Minutes', 'Runs', 'Jobs not finished'],
      list(minutes.repositories)
        .filter((row) => (num(row.minutes) ?? 0) > 0 || (num(row.unfinished_jobs) ?? 0) > 0)
        .sort((a, b) => (num(b.minutes) ?? 0) - (num(a.minutes) ?? 0))
        .map((row) => ({
          cells: [
            text(row.repo),
            String(num(row.minutes) ?? '–'),
            String(num(row.runs) ?? '–'),
            String(num(row.unfinished_jobs) ?? '–'),
          ],
        })),
      minutesProblem ? `Not known: ${minutesProblem}` : 'No paid minutes today.',
    )}`,
    text(total.note) ? `<p class="note">${html(text(total.note))}</p>` : '',
  ].join('');
}
