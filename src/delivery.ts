/**
 * Delivery: is the plan's backlog shrinking, how much work lands, and is the code growing or shrinking. Reads the
 * plan's tracks from the hourly issue ledger (as the Plan page does), Shipru's issue rows and the per-repository line
 * counts.
 */
import { type Tile, type Tone, table, top } from './blocks.ts';
import { line } from './chart.ts';
import { PLAN, PLAN_MAX_MS } from './plan.ts';
import { dayBehind, fresh, instant, type Json, json, list, num, text } from './record.ts';
import type { S3 } from './s3.ts';
import { SHIPRU_MAX_MS } from './shipru.ts';

export const LINES = 'ops/checks/repo-lines/rows.json';
const REPOS = 5;

export type Read = { plan: Json; shipru?: Json; lines: Json[]; problem?: string };

export async function read(s3: S3 | undefined): Promise<Pick<Read, 'plan' | 'lines' | 'problem'>> {
  if (s3 === undefined) return { plan: {}, lines: [], problem: 'No records bucket is set.' };
  const [plan, lines] = await Promise.all([json(s3, PLAN), json(s3, LINES)]);
  return { plan, lines: list(lines.rows) };
}

const utcDay = (moment: number): string => new Date(moment).toISOString().slice(0, 10);

const DAY_MS = 86_400_000;

function shipruDays(record: Json, now: number) {
  const latest = new Map<string | Json, Json>();
  let firstTaken = Infinity;
  let firstEnded = Infinity;
  for (const row of list(record.rows)) {
    if (row.table !== 'issue') continue;
    const taken = instant(row.taken);
    const ended = instant(row.ended);
    if (taken !== undefined && taken > now) continue;
    if (taken !== undefined) firstTaken = Math.min(firstTaken, taken);
    if (ended !== undefined && ended <= now) firstEnded = Math.min(firstEnded, ended);
    // Without an item there is no way to join this try to another one.
    const key = text(row.item) || row;
    const seen = latest.get(key);
    if (!seen || (taken ?? 0) >= (instant(seen.taken) ?? 0)) latest.set(key, row);
  }
  const counts = new Map<string, number>();
  // The record's reach is its earliest try of any item, measured before later tries replace earlier ones.
  const reach = Math.min(firstTaken, firstEnded);
  for (const row of latest.values()) {
    const ended = instant(row.ended);
    if (row.stage !== 'landed' || ended === undefined || ended > now) continue;
    const day = utcDay(ended);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  // Only draw zeros within the record's coverage; a current record runs through today, even on quiet days.
  const points: [string, number][] = [];
  const first = firstTaken === Infinity ? firstEnded : firstTaken;
  const end = Math.floor(now / DAY_MS) * DAY_MS;
  for (let day = Math.floor(first / DAY_MS) * DAY_MS; day <= end; day += DAY_MS) {
    const date = utcDay(day);
    points.push([date, counts.get(date) ?? 0]);
  }
  return { counts, points, rows: latest.size, reach };
}

/** A count of lines, or nothing if the row has none. */
const counted = (value: unknown): number | undefined =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
const shown = (value: number | undefined): string => value?.toLocaleString('en-US') ?? '–';
const signed = (value: number): string => `${value > 0 ? '+' : ''}${value.toLocaleString('en-US')}`;

export function page(found: Read, now: Date): string {
  // An old plan or Shipru record is shown as not known, never as the last good numbers.
  const plan = fresh(found.plan, now, PLAN_MAX_MS, 'plan', { rows: 'list' });
  const shipruRead = fresh(found.shipru, now, SHIPRU_MAX_MS, 'Shipru record', { rows: 'list' });
  const shipru = shipruDays(shipruRead.value, now.getTime());
  const start = utcDay(now.getTime() - 6 * DAY_MS);
  const before = utcDay(now.getTime() - 13 * DAY_MS);
  const week = (from: string, until: string): number =>
    [...shipru.counts].reduce((total, [day, count]) => (day >= from && day < until ? total + count : total), 0);
  // A record with no issue rows says nothing about landings: not known, never 0.
  const shipruProblem = shipruRead.problem ?? (shipru.rows === 0 ? 'The Shipru record has no issue rows.' : undefined);
  const shipruKnown = shipruProblem === undefined;
  const landedTotal = shipruKnown ? week(start, utcDay(now.getTime() + DAY_MS)) : undefined;
  // The week before counts only where the record reaches back to its start.
  const covered = shipru.reach <= Date.parse(`${before}T00:00:00Z`);
  const beforeTotal = shipruKnown && covered ? week(before, start) : undefined;
  // The open tracks' own counts, as the ledger writes them; a track without them leaves the total not known.
  const tracks = list(plan.value.rows).filter((row) => row.table === 'track' && text(row.state) === 'open');
  const sum = (field: string): number | undefined =>
    plan.problem || tracks.some((row) => num(row[field]) === undefined)
      ? undefined
      : tracks.reduce((total, row) => total + (num(row[field]) ?? 0), 0);
  const open = sum('open');
  const opened = sum('opened_7d');
  const closed = sum('closed_7d');
  const net = opened !== undefined && closed !== undefined ? opened - closed : undefined;
  // A day's scan may skip repositories or leave one without a count, so each repository counts at its last known size; a day is drawn once most
  // of today's repositories had been counted at least once.
  const scanDays = [...new Set(found.lines.map((row) => text(row.day)))].sort();
  const lastDay = scanDays.at(-1) ?? '';
  // Of two rows of one repository on one day the last one counts.
  const rowsOf = (day: string) =>
    new Map(found.lines.filter((row) => text(row.day) === day).map((row) => [text(row.repo), row]));
  const latest = rowsOf(lastDay);
  const known = new Map<string, number>();
  const first = new Map<string, { day: string; code: number }>();
  const codeDays: [string, number][] = [];
  for (const day of scanDays) {
    for (const [repo, row] of rowsOf(day)) {
      const size = counted(row.code);
      if (size === undefined) continue;
      known.set(repo, size);
      if (!first.has(repo)) first.set(repo, { day, code: size });
    }
    if (known.size > 0 && known.size >= 0.9 * latest.size)
      codeDays.push([day, [...known.values()].reduce((sum, value) => sum + value, 0)]);
  }
  const code = codeDays.at(-1)?.[1];
  const without = [...latest].flatMap(([repo, row]) => (counted(row.code) === undefined ? [repo] : []));
  const missing = without.length
    ? `No line count on ${lastDay} for ${without.length} of ${latest.size} repositories; ${without.filter((repo) => known.has(repo)).length} of them count at their last known size.`
    : undefined;
  // Growth is each repository's own change since it was first counted, so a repository counted for the first time
  // today doesn't read as new code.
  // It is read from the same last known size per repository as the total, so a repository skipped today counts at
  // its last size in both.
  const codeChange =
    scanDays.length > 1 && code !== undefined
      ? [...known].reduce((sum, [repo, size]) => sum + size - (first.get(repo)?.code ?? size), 0)
      : undefined;
  const grew = codeChange !== undefined && codeChange > 0;
  const since = scanDays[0] ?? '';
  const tone: Tone =
    open === undefined || net === undefined
      ? 'unknown'
      : net > 0
        ? 'bad'
        : !shipruKnown
          ? 'unknown'
          : // Fewer lines is the target: growth is known, and to watch.
            grew
            ? 'watch'
            : 'good';
  const said = `${open === undefined || net === undefined ? 'Open plan items are not known' : `${open} plan items open in ${tracks.length} tracks (${net > 0 ? 'up' : 'down'} ${Math.abs(net)} in 7 days: ${opened} opened, ${closed} closed)`}; ${landedTotal === undefined ? 'items landed not known' : `${landedTotal} items landed in 7 days`}; code ${code === undefined ? 'size unknown' : `${code.toLocaleString('en-US')} lines`}${codeChange === undefined ? '' : `, ${signed(codeChange)} since ${since}`}.`;
  const landedNote = !shipruKnown
    ? `Shipru is not known: ${shipruProblem}`
    : landedTotal === undefined || beforeTotal === undefined
      ? 'the week before is not covered by the record'
      : `${signed(landedTotal - beforeTotal)} on the 7 days before`;
  const numbers: Tile[] = [
    {
      label: 'Plan items open',
      value: open === undefined ? '–' : open.toLocaleString('en-US'),
      note: net === undefined ? 'change not known' : `${signed(net)} in 7 days`,
      tone: open === undefined || net === undefined ? 'unknown' : net > 0 ? 'bad' : 'good',
    },
    {
      label: 'Items landed in 7 days',
      value: landedTotal === undefined ? '–' : String(landedTotal),
      note: landedNote,
      ...(shipruKnown ? {} : { tone: 'unknown' as const }),
    },
    {
      label: 'Lines of code',
      value: code === undefined ? '–' : code.toLocaleString('en-US'),
      note:
        codeChange === undefined
          ? scanDays.length > 1
            ? 'change not known'
            : 'one day so far'
          : `${grew ? 'grew ' : ''}${signed(codeChange)} since ${since}; fewer is better`,
      tone: code === undefined || dayBehind(lastDay, now) ? 'unknown' : grew ? 'watch' : 'plain',
    },
  ];
  const landed = line('Items landed by day', [{ name: 'Shipru', points: shipru.points }]);
  const lines = line('Lines of code across all repositories', [{ name: 'Code', points: codeDays }], '', [], {
    fromZero: false,
  });
  const repos = table(
    ['Repository', 'Code', 'Change', 'Since', 'Config', 'Docs'],
    [...latest]
      .map(([repo, row]) => ({ repo, row, size: known.get(repo), from: first.get(repo) }))
      .sort((a, b) => (b.size ?? -1) - (a.size ?? -1))
      .slice(0, REPOS)
      .map(({ repo, row, size, from }) => ({
        cells: [
          repo,
          shown(size),
          size === undefined || from === undefined ? '–' : signed(size - from.code),
          from?.day ?? '–',
          shown(counted(row.config)),
          shown(counted(row.docs)),
        ],
      })),
    'No line counts.',
  );
  return [
    top(said, tone, numbers, { problems: [plan.problem, shipruProblem, missing] }),
    '<p class="note">What the fleet delivers: plan items open, items Shipru landed by day, and how many lines of code each repository holds.</p>',
    `<div class="charts">${landed}${lines}</div>`,
    `<h2>Largest repositories</h2>${repos}`,
  ].join('');
}
