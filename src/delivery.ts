/**
 * Delivery: is the backlog shrinking, how much work lands, and is the code growing or shrinking. Reads the daily
 * issue scan, Praxis's day rows and the per-repository line counts.
 */
import { type Cell, type Tile, type Tone, table, tiles, verdict } from './blocks.ts';
import { line } from './chart.ts';
import { PRAXIS } from './praxis.ts';
import { type Json, list, num, object, text } from './record.ts';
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

const signed = (value: number): string => `${value > 0 ? '+' : ''}${value.toLocaleString('en-US')}`;
const issueLink = (row: Json): Cell => {
  const repo = text(row.repo);
  const number = num(row.number);
  const name = `${repo.replace(/^nousergon\//, '')}#${number ?? ''}`;
  return repo && number !== undefined ? { text: name, href: `https://github.com/${repo}/issues/${number}` } : name;
};

export function page(found: Read): string {
  const metrics = object(found.issues.metrics);
  const open = num(metrics.open_count);
  const opened = num(metrics.opened_last_24h) ?? 0;
  const closed = num(metrics.closed_last_24h) ?? 0;
  const parked = num(metrics.parked_last_24h) ?? 0;
  const net = opened - closed - parked;
  const days = list(found.praxis.rows)
    .filter((row) => row.table === 'day')
    .sort((a, b) => text(a.day).localeCompare(text(b.day)));
  const landedWeek = days.slice(-7).reduce((sum, row) => sum + (num(row.landed) ?? 0), 0);
  const landedBefore = days.slice(-14, -7).reduce((sum, row) => sum + (num(row.landed) ?? 0), 0);
  const firstTry = num(days.at(-1)?.last20_first_attempt_pct);
  const byDay = new Map<string, number>();
  for (const row of found.lines) byDay.set(text(row.day), (byDay.get(text(row.day)) ?? 0) + (num(row.code) ?? 0));
  const codeDays = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
  const firstDay = codeDays[0]?.[0] ?? '';
  const lastDay = codeDays.at(-1)?.[0] ?? '';
  const code = codeDays.at(-1)?.[1];
  const codeChange = code !== undefined && codeDays[0] ? code - codeDays[0][1] : undefined;
  const tone: Tone = open === undefined ? 'unknown' : net > 0 ? 'bad' : 'good';
  const said = `${open ?? 'An unknown number of'} issues open (${signed(-net)} closed or parked on the day: ${opened} opened, ${closed} closed, ${parked} parked); ${landedWeek} items landed in 7 days; code ${code === undefined ? 'size unknown' : `${code.toLocaleString('en-US')} lines`}${codeChange === undefined ? '' : `, ${signed(codeChange)} since ${firstDay}`}.`;
  const numbers: Tile[] = [
    {
      label: 'Issues open',
      value: open === undefined ? '–' : open.toLocaleString('en-US'),
      note: `${signed(net)} on the day`,
      tone: open === undefined ? 'unknown' : net > 0 ? 'bad' : 'good',
    },
    {
      label: 'Median issue age',
      value: `${Math.round(num(metrics.median_age_days) ?? 0)} days`,
      note: 'half the open issues are younger',
    },
    {
      label: 'Items landed in 7 days',
      value: String(landedWeek),
      note: `${signed(landedWeek - landedBefore)} on the 7 days before`,
    },
    {
      label: 'Passed review on the first try',
      value: firstTry === undefined ? '–' : `${firstTry}%`,
      note: 'of the last 20 finished items',
    },
    {
      label: 'Lines of code',
      value: code === undefined ? '–' : code.toLocaleString('en-US'),
      note: codeChange === undefined ? 'one day so far' : `${signed(codeChange)} since ${firstDay}; fewer is better`,
      tone: codeChange !== undefined && codeChange > 0 ? 'unknown' : 'plain',
    },
  ];
  const landed = line('Items landed by day', [
    { name: 'Landed', points: days.map((row) => [text(row.day), num(row.landed) ?? 0]) },
  ]);
  const lines = line('Lines of code across all repositories', [{ name: 'Code', points: codeDays }], '', [], false);
  const latest = found.lines.filter((row) => row.day === lastDay);
  const earliest = new Map(
    found.lines.filter((row) => row.day === firstDay).map((row) => [text(row.repo), num(row.code) ?? 0]),
  );
  const repos = table(
    ['Repository', 'Code', `Since ${firstDay}`, 'Config', 'Docs'],
    [...latest]
      .sort((a, b) => (num(b.code) ?? 0) - (num(a.code) ?? 0))
      .slice(0, REPOS)
      .map((row) => ({
        cells: [
          text(row.repo),
          (num(row.code) ?? 0).toLocaleString('en-US'),
          signed((num(row.code) ?? 0) - (earliest.get(text(row.repo)) ?? num(row.code) ?? 0)),
          (num(row.config) ?? 0).toLocaleString('en-US'),
          (num(row.docs) ?? 0).toLocaleString('en-US'),
        ],
      })),
    'No line counts.',
  );
  const oldest = table(
    ['Issue', 'Title', 'Days open'],
    list(metrics.oldest_ten).map((row) => ({
      cells: [issueLink(row), text(row.title), String(Math.round(num(row.age_days) ?? 0))],
    })),
    'No issue scan.',
  );
  return [
    verdict(said, tone),
    tiles(numbers),
    `<div class="charts">${landed}${lines}</div>`,
    `<h2>Largest repositories</h2>${repos}`,
    `<h2>Oldest open issues</h2>${oldest}`,
  ].join('');
}
