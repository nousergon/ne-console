/**
 * Media: the week's five readings and what came before them. The reading-list job writes one index a week; this
 * page only reads it. It is the one page about the reader's own learning, not a running system.
 */
import { type Cell, cell, type Tile, type Tone, table, tiles, verdict } from './blocks.ts';
import { html } from './page.ts';
import { text } from './record.ts';
import type { S3 } from './s3.ts';

/** The reading list's weekly index. */
export const INDEX = 'ops/reading-list/index.json';
/** The index is written each Sunday; past this many days it is a week late. */
const LATE_DAYS = 8;
const PAST_WEEKS = 4;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export type Read = { index?: Json; problem?: string };

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { problem: 'No records bucket is set, so the reading list cannot be read.' };
  try {
    return { index: object(JSON.parse(await s3.get(INDEX))) };
  } catch {
    return { problem: 'The reading list could not be read.' };
  }
}

const title = (row: Json): Cell => {
  const name = text(row.title) || '(untitled)';
  const href = text(row.url);
  return href ? { text: name, href } : name;
};

export function page(found: Read, now: Date): string {
  if (found.index === undefined) return verdict(found.problem ?? 'The reading list could not be read.', 'unknown');
  const index = found.index;
  const summary = object(index.summary);
  const week = text(index.week);
  const written = new Date(text(index.generated_at));
  const ageDays = Number.isNaN(written.getTime()) ? undefined : (now.getTime() - written.getTime()) / 86_400_000;
  const late = ageDays === undefined || ageDays > LATE_DAYS;
  const sources = list(index.sources);
  const failed = sources.filter((source) => source.ok !== true);
  const unread = num(summary.still_unread) ?? 0;
  const tone: Tone = late ? 'bad' : failed.length ? 'unknown' : 'good';
  const said = late
    ? `The reading list is late: the newest week is ${week || 'unknown'}.`
    : `Week of ${week}: five picks, ${unread} carried over unread; ${failed.length ? `${failed.length} of ${sources.length} sources failed` : 'every source was read'}.`;
  const numbers: Tile[] = [
    {
      label: 'New candidates this week',
      value: String(num(summary.new_this_week) ?? '–'),
      note: `from ${sources.length - failed.length} of ${sources.length} sources`,
    },
    {
      label: 'Marked done',
      value: String(num(summary.marked_done) ?? '–'),
      note: `of ${list(index.history).length} picked so far`,
    },
    {
      label: 'Carried over unread',
      value: String(unread),
      note: 'a pick still unread comes back next week',
      tone: unread > 2 ? 'unknown' : 'plain',
    },
    { label: 'Backlog', value: String(num(summary.backlog_size) ?? '–'), note: 'candidates kept for later weeks' },
  ];
  const picks = list(index.current);
  const current = picks.length
    ? `<ol class="picks">${picks
        .map((row) => {
          const link = cell(title(row));
          const by = [text(row.kind), text(row.authors)].filter(Boolean).join(' · ');
          return `<li>${link}${by ? ` <small>${html(by)}</small>` : ''}<p>${html(text(row.note) || text(row.why))}</p></li>`;
        })
        .join('')}</ol>`
    : '<p>No picks this week.</p>';
  const weeks = [...new Set(list(index.history).map((row) => text(row.week)))].sort().reverse();
  const past = weeks.filter((value) => value !== week).slice(0, PAST_WEEKS);
  const earlier = table(
    ['Week', 'Reading', 'Kind'],
    list(index.history)
      .filter((row) => past.includes(text(row.week)))
      .sort((a, b) => text(b.week).localeCompare(text(a.week)))
      .map((row) => ({ cells: [text(row.week), title(row), text(row.kind)] })),
    'No earlier weeks.',
  );
  const broken = failed.length
    ? `<p>Sources that failed this week: ${failed.map((source) => html(text(source.name) || text(source.source))).join(', ')}.</p>`
    : '';
  return [
    verdict(said, tone),
    tiles(numbers),
    `<h2>This week's five</h2>${current}`,
    `<h2>The ${past.length} weeks before</h2>${earlier}`,
    broken,
  ].join('');
}
