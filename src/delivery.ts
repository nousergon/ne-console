/**
 * Delivery: is the plan's backlog shrinking, how much work lands, and is the code growing or shrinking. Reads the
 * plan's tracks from the hourly issue ledger (as the Plan page does), Praxis's day rows, Shipru's issue rows and the
 * per-repository line counts.
 */
import { type Tile, type Tone, table, top } from './blocks.ts';
import { line } from './chart.ts';
import { PLAN, PLAN_MAX_MS } from './plan.ts';
import { builderState, PRAXIS_MAX_MS } from './praxis.ts';
import { dayBehind, fresh, type Json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

export const LINES = 'ops/checks/repo-lines/rows.json';
const REPOS = 5;

export type Read = { plan: Json; praxis: Json; shipru?: Json; lines: Json[]; problem?: string };

const json = async (s3: S3, key: string): Promise<Json> => {
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
};

export async function read(s3: S3 | undefined): Promise<Pick<Read, 'plan' | 'lines' | 'problem'>> {
  if (s3 === undefined) return { plan: {}, lines: [], problem: 'No records bucket is set.' };
  const [plan, lines] = await Promise.all([json(s3, PLAN), json(s3, LINES)]);
  return { plan, lines: list(lines.rows) };
}

const at = (value: unknown): number | undefined => {
  const moment = Date.parse(text(value));
  return Number.isNaN(moment) ? undefined : moment;
};
const utcDay = (moment: number): string => new Date(moment).toISOString().slice(0, 10);

const DAY_MS = 86_400_000;

function shipruDays(record: Json, now: number) {
  const latest = new Map<string | Json, Json>();
  let firstTaken = Infinity;
  let firstEnded = Infinity;
  for (const row of list(record.rows)) {
    if (row.table !== 'issue') continue;
    const taken = at(row.taken);
    const ended = at(row.ended);
    if (taken !== undefined && taken > now) continue;
    if (taken !== undefined) firstTaken = Math.min(firstTaken, taken);
    if (ended !== undefined && ended <= now) firstEnded = Math.min(firstEnded, ended);
    // Without an item there is no way to join this try to another one.
    const key = text(row.item) || row;
    const seen = latest.get(key);
    if (!seen || (taken ?? 0) >= (at(seen.taken) ?? 0)) latest.set(key, row);
  }
  const counts = new Map<string, number>();
  for (const row of latest.values()) {
    const ended = at(row.ended);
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
  return { counts, points };
}

/** Half of finished items should pass review on the first try; below that, review is doing the building. */
const FIRST_TRY_TARGET_PCT = 50;
const signed = (value: number): string => `${value > 0 ? '+' : ''}${value.toLocaleString('en-US')}`;

export function page(found: Read, now: Date): string {
  // An old plan or Praxis record is shown as not known, never as the last good numbers.
  const plan = fresh(found.plan, now, PLAN_MAX_MS, 'plan', { rows: 'list' });
  // Praxis's days as Praxis judges them (one home): finished, current days only, none when they are old or unknown.
  const state = builderState({ praxis: found.praxis, shipru: found.shipru ?? {} }, now);
  const days = state.days;
  const shipruRead = fresh(found.shipru, now, PRAXIS_MAX_MS, 'Shipru record', { rows: 'list' });
  const shipru = shipruDays(shipruRead.value, now.getTime());
  const praxis = days.map((row): [string, number | undefined] => [text(row.day), num(row.landed)]);
  const start = utcDay(now.getTime() - 6 * DAY_MS);
  const before = utcDay(now.getTime() - 13 * DAY_MS);
  function week(rows: Iterable<[string, number | undefined]>, from: string, until: string) {
    let total = 0;
    for (const [day, count] of rows) {
      if (day < from || day >= until) continue;
      if (count === undefined) return undefined;
      total += count;
    }
    return total;
  }
  const tomorrow = utcDay(now.getTime() + DAY_MS);
  // Praxis only has finished days, one or two dates behind today: anchor its two windows at its newest finished day.
  const praxisEnd = Date.parse(`${text(days.at(-1)?.day)}T00:00:00Z`);
  const praxisFrom = Number.isNaN(praxisEnd) ? start : utcDay(praxisEnd - 6 * DAY_MS);
  const praxisUntil = Number.isNaN(praxisEnd) ? tomorrow : utcDay(praxisEnd + DAY_MS);
  const praxisBefore = Number.isNaN(praxisEnd) ? before : utcDay(praxisEnd - 13 * DAY_MS);
  const landedWeek = state.landed === undefined ? undefined : week(praxis, praxisFrom, praxisUntil);
  const landedBefore = state.landed === undefined ? undefined : week(praxis, praxisBefore, praxisFrom);
  const shipruWeek = week(shipru.counts, start, tomorrow) ?? 0;
  const shipruBefore = week(shipru.counts, before, start) ?? 0;
  const praxisKnown = landedWeek !== undefined;
  const praxisProblem = praxisKnown
    ? undefined
    : state.landed === undefined
      ? state.why
      : 'A Praxis day lacks a landed count';
  const shipruKnown = shipruRead.problem === undefined;
  const bothKnown = praxisKnown && shipruKnown;
  const landedTotal = bothKnown ? landedWeek + shipruWeek : undefined;
  const beforeTotal = bothKnown && landedBefore !== undefined ? landedBefore + shipruBefore : undefined;
  const firstTry = num(days.at(-1)?.last20_first_attempt_pct);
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
          !bothKnown ||
            (codeChange !== undefined && codeChange > 0) ||
            (firstTry !== undefined && firstTry < FIRST_TRY_TARGET_PCT)
          ? 'unknown'
          : 'good';
  const said = `${open === undefined || net === undefined ? 'Open plan items are not known' : `${open} plan items open in ${tracks.length} tracks (${net > 0 ? 'up' : 'down'} ${Math.abs(net)} in 7 days: ${opened} opened, ${closed} closed)`}; ${bothKnown ? `${landedTotal} items landed in 7 days, ${firstTry ?? '–'}% of the last 20 passed review first time` : 'items landed not known'}; code ${code === undefined ? 'size unknown' : `${code.toLocaleString('en-US')} lines`}${codeChange === undefined ? '' : `, ${signed(codeChange)} since ${since}`}.`;
  const unknownBuilders = [
    praxisKnown ? '' : `Praxis is not known: ${praxisProblem ?? 'the Praxis record is not current'}`,
    shipruKnown ? '' : `Shipru is not known: ${shipruRead.problem ?? 'the Shipru record is not current'}`,
  ].filter(Boolean);
  const change =
    landedTotal === undefined || beforeTotal === undefined ? 'change not known' : signed(landedTotal - beforeTotal);
  const landedNote = bothKnown
    ? `${change} on the 7 days before; Praxis ${landedWeek}, Shipru ${shipruWeek}`
    : `${unknownBuilders.join('; ')}${praxisKnown ? `; Praxis ${landedWeek} in the last 7 days` : ''}${shipruKnown ? `; Shipru ${shipruWeek} in the last 7 days` : ''}`;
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
      ...(bothKnown ? {} : { tone: 'unknown' as const }),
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
    { name: 'Praxis', points: praxis.filter((point): point is [string, number] => point[1] !== undefined) },
    { name: 'Shipru', points: shipru.points },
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
  return [
    top(said, tone, numbers, { problems: [plan.problem, praxisProblem, shipruRead.problem] }),
    '<p class="note">What the fleet delivers: plan items open, items landed by day by Praxis and Shipru, and how many lines of code each repository holds.</p>',
    `<div class="charts">${landed}${lines}</div>`,
    `<h2>Largest repositories</h2>${repos}`,
  ].join('');
}
