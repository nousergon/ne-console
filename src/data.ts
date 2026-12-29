/**
 * Data: did every feed run, and how far is the data-collection board from done. Reads the board, the run log's day
 * folders (one listing per feed, not per file) and the board's daily history rows.
 */
import { type Tile, type Tone, table, top, verdict } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { fresh, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

export const BOARD = 'data_collection/gates/board/latest.json';
export const RUNS = 'data_collection/runs/';
export const HISTORY = 'data_collection/runs/report.daily/';
/** Days the feed grid shows. */
export const GRID_DAYS = 14;
/** Days of board history the chart draws. */
const HISTORY_DAYS = 45;
const BOARD_MAX_MS = 3 * 86_400_000;

/** `missed` is the day of the due run the board found no record of, from its own words. */
type Feed = { id: string; name: string; met: boolean; detail: string; days: Set<string>; missed?: string };
export type Read = {
  board: Record<string, unknown>;
  feeds: Feed[];
  history: { day: string; met: number; total: number }[];
  problem?: string;
};

const fraction = (value: string): [number, number] | undefined => {
  const found = /^(\d+)\/(\d+)$/.exec(value);
  return found ? [Number(found[1]), Number(found[2])] : undefined;
};

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { board: {}, feeds: [], history: [], problem: 'No records bucket is set.' };
  let board: Record<string, unknown>;
  try {
    board = object(JSON.parse(await s3.get(BOARD)));
  } catch {
    return { board: {}, feeds: [], history: [], problem: 'The data-collection board could not be read.' };
  }
  const units = list(board.units).filter((row) => text(row.clause).endsWith('.run_record'));
  const feeds = await Promise.all(
    units.map(async (row): Promise<Feed> => {
      const id = text(row.unit_id);
      const folders = s3.folders ? await s3.folders(`${RUNS}${id}/`).catch(() => []) : [];
      return {
        id,
        name: text(row.component_id).replace(/^data-collector-d\d+-/, '') || id,
        met: text(row.state) === 'MET',
        detail: text(row.detail),
        ...(text(row.state) === 'MET' ? {} : missedDay(text(row.detail))),
        days: new Set(folders.map((folder) => folder.slice(`${RUNS}${id}/`.length, -1))),
      };
    }),
  );
  const rows = (await s3.list(HISTORY).catch(() => [])).filter((item) => item.key.endsWith('/history_row.json'));
  const latest = new Map<string, string>();
  for (const item of rows) latest.set(item.key.slice(HISTORY.length, HISTORY.length + 10), item.key);
  const days = [...latest.keys()].sort().slice(-HISTORY_DAYS);
  const history = (
    await Promise.all(
      days.map(async (day) => {
        try {
          const found = fraction(
            text(object(object(JSON.parse(await s3.get(latest.get(day) ?? ''))).columns)['board met']),
          );
          return found ? { day, met: found[0], total: found[1] } : undefined;
        } catch {
          return undefined;
        }
      }),
    )
  ).filter((row) => row !== undefined);
  return { board, feeds, history };
}

const missedDay = (detail: string): { missed?: string } => {
  const day = /run due at (\d{4}-\d{2}-\d{2})/.exec(detail)?.[1];
  return day ? { missed: day } : {};
};

const back = (now: Date, days: number): string[] =>
  Array.from({ length: days }, (_, at) =>
    new Date(now.getTime() - (days - 1 - at) * 86_400_000).toISOString().slice(0, 10),
  );

export function page(found: Read, components: string, now: Date): string {
  if (found.problem) return verdict(found.problem, 'unknown');
  // The board is written once a trading day; past three days it is out of date (a long weekend included), and
  // neither it nor the feeds read from it are used.
  const read = fresh(found.board, now, BOARD_MAX_MS, 'data-collection board', {
    clauses_met: 'number',
    clauses_total: 'number',
  });
  const boardStale = read.problem;
  const board = read.value;
  const feeds = boardStale ? [] : found.feeds;
  const known = feeds.length > 0;
  const met = num(board.clauses_met);
  const total = num(board.clauses_total);
  const late = feeds.filter((feed) => !feed.met);
  const links = object(board.connection_counts);
  // The chart ends with the board's own reading, so its last point and the tile are the same number.
  const series: [string, number][] = found.history.map((row): [string, number] => [row.day, row.met]);
  const boardDay = text(board.trading_day);
  if (met !== undefined && boardDay && !series.some(([day]) => day === boardDay)) series.push([boardDay, met]);
  series.sort(([x], [y]) => x.localeCompare(y));
  const weekAgo = found.history.at(-8);
  const newest = found.history.at(-1);
  const moved = newest && weekAgo ? newest.met - weekAgo.met : undefined;
  const tone: Tone = late.length ? 'bad' : !known ? 'unknown' : 'good';
  const said = `Trading day ${text(board.trading_day) || '–'}: ${known ? `${feeds.length - late.length} of ${feeds.length}` : 'an unknown number of'} feeds ran when due; the board has ${met ?? '–'} of ${total ?? '–'} checks met${moved === undefined ? '' : ` (${moved >= 0 ? '+' : ''}${moved} in a week)`}.`;
  const numbers: Tile[] = [
    {
      label: 'Feeds that ran when due',
      value: known ? `${feeds.length - late.length} of ${feeds.length}` : '–',
      note: 'target: all',
      tone: late.length ? 'bad' : known ? 'good' : 'unknown',
    },
    {
      label: 'Board checks met',
      value: met !== undefined && total ? `${((100 * met) / total).toFixed(0)}%` : '–',
      note: `${met ?? '–'} of ${total ?? '–'}; ${moved === undefined ? 'no week-ago reading' : `${moved >= 0 ? '+' : ''}${moved} on last week`}`,
    },
    {
      label: 'Feeds connected',
      value: `${num(links.connected) ?? '–'} of ${num(links.units_total) ?? '–'}`,
      note: `${num(links.unconnected) ?? '–'} not connected, ${num(links.unconnected_undecided) ?? '–'} of them undecided`,
      tone: (num(links.unconnected_undecided) ?? 0) > 0 ? 'unknown' : 'plain',
    },
    {
      label: 'Checks not yet wired',
      value: String(num(board.clauses_unconnected) ?? '–'),
      note: 'graded by no gate yet',
    },
  ];
  const chart = line(
    'Board checks met, by trading day, as the daily data report counts them',
    [{ name: 'Met', points: series }],
    '',
    [],
    { fromZero: false },
  );
  const days = back(now, GRID_DAYS);
  const head = `<tr><th>Feed</th>${days.map((day) => `<th title="${day}">${day.slice(8)}</th>`).join('')}</tr>`;
  const body = [...feeds]
    .sort((a, b) => Number(a.met) - Number(b.met) || a.id.localeCompare(b.id, 'en', { numeric: true }))
    .map(
      (feed) =>
        `<tr><td style="background:${feed.met ? '#d7f5dd' : '#fdd8d8'}" title="${html(feed.detail)}">${html(feed.id)} ${html(feed.name)}</td>${days
          .map(
            (day) =>
              `<td class="cell${feed.days.has(day) ? ' ran' : feed.missed === day ? ' missed' : ''}" title="${html(`${feed.id} ${day}${feed.missed === day ? ': due, no run recorded' : ''}`)}"></td>`,
          )
          .join('')}</tr>`,
    )
    .join('');
  const key =
    '<p class="note">How to read it: each row is one data feed and each square one day, oldest on the left. Green: the feed ran that day. Red: it was due that day and no run was recorded. Grey: no run that day, which is normal on a day it is not due (a weekly feed, a weekend or a market holiday). The name on the left is green when the feed\'s latest due run happened and red when it missed one.</p>';
  const grid = `${key}<table class="grid">${head}${body}</table>`;
  const missed = table(
    ['Feed', 'What the board found', 'Next step'],
    late.map((feed) => ({
      cells: [
        `${feed.id} ${feed.name}`,
        feed.detail.split(/ — |\. (?=[A-Z])/)[0] ?? '',
        'The data collector owner reruns it or finds why it did not run; the square turns green once a run is recorded.',
      ],
      tone: 'bad' as const,
    })),
    known ? 'Every feed ran when due.' : 'Which feeds ran is not known.',
  );
  return [
    top(said, tone, numbers, { problems: [boardStale ?? (known ? undefined : 'The board lists no feeds.')] }),
    '<p class="note">Whether the market data the trading models need arrived on time: each feed that was due, whether it ran, and the progress of the data board\'s checks.</p>',
    `<div class="charts">${chart}</div>`,
    `<h2>Feeds that missed a run</h2>${missed}`,
    `<h2>The last ${GRID_DAYS} days, feed by feed</h2>${grid}`,
    components,
  ].join('');
}
