/**
 * Delivery: is the backlog shrinking, how much work lands, and is the code growing or shrinking. Reads the daily
 * issue scan, Praxis's day rows and the per-repository line counts.
 */
import { type Cell, type Tile, type Tone, table, top } from './blocks.ts';
import { line } from './chart.ts';
import { builderState, PRAXIS } from './praxis.ts';
import { DAILY_MAX_MS, dayBehind, fresh, type Json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

export const ISSUES = 'ops/checks/issue_life/latest.json';
export const LINES = 'ops/checks/repo-lines/rows.json';
const REPOS = 12;

export type Read = { issues: Json; praxis: Json; lines: Json[]; problem?: string };

const json = async (s3: S3, key: string): Promise<Json> => {
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
};

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { issues: {}, praxis: {}, lines: [], problem: 'No records bucket is set.' };
  const [issues, praxis, lines] = await Promise.all([json(s3, ISSUES), json(s3, PRAXIS), json(s3, LINES)]);
  return { issues, praxis, lines: list(lines.rows) };
}

/** Half of finished items should pass review on the first try; below that, review is doing the building. */
const FIRST_TRY_TARGET_PCT = 50;
const signed = (value: number): string => `${value > 0 ? '+' : ''}${value.toLocaleString('en-US')}`;
const issueLink = (row: Json): Cell => {
  const repo = text(row.repo);
  const number = num(row.number);
  const name = `${repo.replace(/^nousergon\//, '')}#${number ?? ''}`;
  return repo && number !== undefined ? { text: name, href: `https://github.com/${repo}/issues/${number}` } : name;
};

export function page(found: Read, now: Date): string {
  // An old scan or Praxis record is shown as not known, never as the last good numbers.
  const issues = fresh(found.issues, now, DAILY_MAX_MS, 'issue scan', { metrics: 'object' });
  // Praxis's days as Praxis judges them (one home): finished, current days only, none when they are old or unknown.
  const state = builderState({ praxis: found.praxis, shipru: {} }, now);
  const praxisProblem = state.days.length ? undefined : (state.why ?? 'Praxis has no finished day');
  const metrics = object(issues.value.metrics);
  const open = num(metrics.open_count);
  const opened = num(metrics.opened_last_24h);
  const closed = num(metrics.closed_last_24h);
  const parked = num(metrics.parked_last_24h);
  const net =
    opened !== undefined && closed !== undefined && parked !== undefined ? opened - closed - parked : undefined;
  const median = num(metrics.median_age_days);
  const days = state.days;
  const landedWeek = days.slice(-7).reduce((sum, row) => sum + (num(row.landed) ?? 0), 0);
  const landedBefore = days.slice(-14, -7).reduce((sum, row) => sum + (num(row.landed) ?? 0), 0);
  const firstTry = num(days.at(-1)?.last20_first_attempt_pct);
  // A day's scan may skip repositories, so each repository counts at its last known size; a day is drawn once most
  // of today's repositories had been counted at least once.
  const scanDays = [...new Set(found.lines.map((row) => text(row.day)))].sort();
  const lastDay = scanDays.at(-1) ?? '';
  const latest = found.lines.filter((row) => row.day === lastDay);
  const known = new Map<string, number>();
  const first = new Map<string, { day: string; code: number }>();
  const codeDays: [string, number][] = [];
  for (const day of scanDays) {
    for (const row of found.lines.filter((one) => one.day === day)) {
      known.set(text(row.repo), num(row.code) ?? 0);
      if (!first.has(text(row.repo))) first.set(text(row.repo), { day, code: num(row.code) ?? 0 });
    }
    if (known.size >= 0.9 * latest.length)
      codeDays.push([day, [...known.values()].reduce((sum, value) => sum + value, 0)]);
  }
  const code = codeDays.at(-1)?.[1];
  // Growth is each repository's own change since it was first counted, so a repository counted for the first time
  // today doesn't read as new code.
  const codeChange =
    scanDays.length > 1
      ? latest.reduce(
          (sum, row) => sum + (num(row.code) ?? 0) - (first.get(text(row.repo))?.code ?? num(row.code) ?? 0),
          0,
        )
      : undefined;
  const since = scanDays[0] ?? '';
  const tone: Tone =
    open === undefined || net === undefined
      ? 'unknown'
      : net > 0
        ? 'bad'
        : // Fewer lines and first-try passes are the targets: growth or a low pass rate is not green.
          !days.length ||
            (codeChange !== undefined && codeChange > 0) ||
            (firstTry !== undefined && firstTry < FIRST_TRY_TARGET_PCT)
          ? 'unknown'
          : 'good';
  const said = `${open === undefined || net === undefined ? 'Open issues are not known' : `${open} issues open (${net > 0 ? 'up' : 'down'} ${Math.abs(net)} on the day: ${opened} opened, ${closed} closed and ${parked} parked)`}; ${days.length ? `${landedWeek} items landed in 7 days, ${firstTry ?? '–'}% of the last 20 passed review first time` : 'items landed not known'}; code ${code === undefined ? 'size unknown' : `${code.toLocaleString('en-US')} lines`}${codeChange === undefined ? '' : `, ${signed(codeChange)} since ${since}`}.`;
  const numbers: Tile[] = [
    {
      label: 'Issues open',
      value: open === undefined ? '–' : open.toLocaleString('en-US'),
      note: net === undefined ? 'change not known' : `${signed(net)} on the day`,
      tone: open === undefined || net === undefined ? 'unknown' : net > 0 ? 'bad' : 'good',
    },
    {
      label: 'Median issue age',
      value: median === undefined ? '–' : `${Math.round(median)} days`,
      note: 'half the open issues are younger',
      ...(median === undefined ? { tone: 'unknown' as const } : {}),
    },
    {
      label: 'Items landed in 7 days',
      value: days.length ? String(landedWeek) : '–',
      note: days.length
        ? `${signed(landedWeek - landedBefore)} on the 7 days before`
        : (praxisProblem ?? 'the Praxis record is not current'),
      ...(days.length ? {} : { tone: 'unknown' as const }),
    },
    {
      label: 'Passed review on the first try',
      value: firstTry === undefined ? '–' : `${firstTry}%`,
      note: `of the last 20 finished items; target ${FIRST_TRY_TARGET_PCT}%`,
      tone: firstTry === undefined ? 'unknown' : firstTry < FIRST_TRY_TARGET_PCT ? 'bad' : 'good',
    },
    {
      label: 'Lines of code',
      value: code === undefined ? '–' : code.toLocaleString('en-US'),
      note: codeChange === undefined ? 'one day so far' : `${signed(codeChange)} since ${since}; fewer is better`,
      tone:
        code === undefined || dayBehind(lastDay, now) || (codeChange !== undefined && codeChange > 0)
          ? 'unknown'
          : 'plain',
    },
  ];
  const landed = line('Items landed by day', [
    { name: 'Landed', points: days.map((row) => [text(row.day), num(row.landed) ?? 0]) },
  ]);
  const lines = line('Lines of code across all repositories', [{ name: 'Code', points: codeDays }], '', [], false);
  const repos = table(
    ['Repository', 'Code', 'Change', 'Since', 'Config', 'Docs'],
    [...latest]
      .sort((a, b) => (num(b.code) ?? 0) - (num(a.code) ?? 0))
      .slice(0, REPOS)
      .map((row) => ({
        cells: [
          text(row.repo),
          (num(row.code) ?? 0).toLocaleString('en-US'),
          signed((num(row.code) ?? 0) - (first.get(text(row.repo))?.code ?? num(row.code) ?? 0)),
          first.get(text(row.repo))?.day ?? '–',
          (num(row.config) ?? 0).toLocaleString('en-US'),
          (num(row.docs) ?? 0).toLocaleString('en-US'),
        ],
      })),
    'No line counts.',
  );
  const oldest = table(
    ['Issue', 'Days open', 'Title'],
    list(metrics.oldest_ten).map((row) => ({
      cells: [issueLink(row), String(Math.round(num(row.age_days) ?? 0)), text(row.title)],
    })),
    issues.problem
      ? 'The issue scan is not current.'
      : !Array.isArray(metrics.oldest_ten) || open !== 0
        ? 'The issue scan does not list its oldest issues.'
        : 'No open issue.',
  );
  return [
    top(said, tone, numbers, {
      problems: [issues.problem, praxisProblem],
      // The oldest issues must be listed whenever any is open: an empty list beside open issues is not known.
      signals:
        issues.problem || list(metrics.oldest_ten).length || open === 0 ? [] : [['the oldest open issues', 'unknown']],
    }),
    `<div class="charts">${landed}${lines}</div>`,
    `<h2>Largest repositories</h2>${repos}`,
    `<h2>Oldest open issues</h2>${oldest}`,
  ].join('');
}
