/**
 * Media: the week's five readings and five videos or podcasts. The reading-list job writes one index a week for
 * each; this page only reads them. It is the one page about the reader's own learning, not a running system.
 */
import { type Cell, cell, type Tile, type Tone, top, verdict } from './blocks.ts';
import { html } from './page.ts';
import { type Json, list, missing, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The reading list's weekly index. */
export const INDEX = 'ops/reading-list/index.json';
/** The watch list's state: every candidate video, talk, podcast or course, and each week's picks by id. */
export const WATCH = 'ops/reading-list/watch/state.json';
/** The index is written each Sunday; past this many days it is a week late. */
const LATE_DAYS = 8;
/** The list picks this many readings a week. */
const PICKS = 5;

export type Read = { index?: Json; watch?: Json; problem?: string };

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { problem: 'No records bucket is set, so the reading list cannot be read.' };
  const watch = await s3
    .get(WATCH)
    .then((body) => object(JSON.parse(body)))
    .catch(() => undefined);
  try {
    return { index: object(JSON.parse(await s3.get(INDEX))), ...(watch ? { watch } : {}) };
  } catch {
    return { problem: 'The reading list could not be read.', ...(watch ? { watch } : {}) };
  }
}

const title = (row: Json): Cell => {
  const name = text(row.title) || '(untitled)';
  const href = text(row.url);
  return href ? { text: name, href } : name;
};

/** The first sentence of a note: a full stop before a lower-case letter or digit is not an end. */
const firstSentence = (value: string): string => {
  for (let at = 0; at < value.length; at++) {
    const mark = value[at];
    if (mark !== '.' && mark !== '!' && mark !== '?') continue;
    const next = value[at + 1];
    if (next !== undefined && next !== ' ') continue;
    if (mark === '.') {
      const after = value.slice(at + 1).trimStart()[0];
      if (after !== undefined && /[a-z0-9]/.test(after)) continue;
    }
    return value.slice(0, at + 1);
  }
  return value;
};

export function page(found: Read, now: Date): string {
  const watched = `<h2>This week's five to watch or listen to</h2>${watching(found.watch, now)}`;
  if (found.index === undefined)
    return verdict(found.problem ?? 'The reading list could not be read.', 'unknown') + watched;
  const index = found.index;
  // A list without its picks, sources or week can't say what was picked: it says what it lacks.
  const lacks = missing(index, { current: 'list', sources: 'list', week: 'string' }, 'reading list');
  if (lacks) return verdict(lacks, 'unknown') + watched;
  const summary = object(index.summary);
  const week = text(index.week);
  const written = new Date(text(index.generated_at));
  const ageDays = Number.isNaN(written.getTime()) ? undefined : (now.getTime() - written.getTime()) / 86_400_000;
  const late = ageDays === undefined || ageDays > LATE_DAYS;
  const sources = list(index.sources);
  const failed = sources.filter((source) => source.ok !== true);
  const unread = num(summary.still_unread) ?? '–';
  const picked = list(index.current).length;
  const tone: Tone = late ? 'bad' : failed.length || sources.length === 0 || picked < PICKS ? 'unknown' : 'good';
  const said = late
    ? `The reading list is late: the newest week is ${week || 'unknown'}.`
    : `Week of ${week}: ${picked === PICKS ? 'five' : `${picked} of ${PICKS}`} picks, ${unread} carried over unread; ${failed.length ? `${failed.length} of ${sources.length} sources failed` : sources.length ? 'every source was read' : 'which sources were read is not known'}.`;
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
      tone: typeof unread !== 'number' || unread > 2 ? 'unknown' : 'plain',
    },
    { label: 'Backlog', value: String(num(summary.backlog_size) ?? '–'), note: 'candidates kept for later weeks' },
  ];
  const picks = late ? [] : list(index.current);
  const current = picks.length
    ? `<ol class="picks">${picks
        .map((row) => {
          const link = cell(title(row));
          const by = [text(row.kind), text(row.authors)].filter(Boolean).join(' · ');
          return `<li>${link}${by ? ` <small>${html(by)}</small>` : ''}<p>${html(firstSentence(text(row.note) || text(row.why)))}</p></li>`;
        })
        .join('')}</ol>`
    : late
      ? '<p>The list is late, so this week’s picks are not known.</p>'
      : '<p>The list names no picks this week.</p>';
  const broken = failed.length
    ? `<p>Sources that failed this week: ${failed.map((source) => html(text(source.name) || text(source.source))).join(', ')}.</p>`
    : '';
  return [
    top(said, tone, numbers),
    '<p class="note">Your own learning, not a running system: each Sunday a job picks five readings and five videos or podcasts on AI engineering from the sources it follows. A pick you have not marked done comes back the next week.</p>',
    `<h2>This week's five readings</h2>${current}`,
    broken,
    watched,
  ].join('');
}

/** The watch list's newest week: its picks by id from the candidates, or why they are not known. */
function watching(watch: Json | undefined, now: Date): string {
  if (watch === undefined) return '<p>The watch list could not be read.</p>';
  const week = list(watch.weeks).at(-1);
  const published = new Date(text(week?.published_at));
  if (week === undefined || Number.isNaN(published.getTime())) return '<p>The watch list names no week.</p>';
  if ((now.getTime() - published.getTime()) / 86_400_000 > LATE_DAYS)
    return `<p>The watch list is late: its newest week is ${html(text(week.week))}.</p>`;
  const items = object(watch.items);
  const picks = (Array.isArray(week.picks) ? week.picks : []).map((id) => object(items[text(id)]));
  if (!picks.length) return '<p>The watch list names no picks this week.</p>';
  return `<ol class="picks">${picks
    .map((row) => {
      const by = [text(row.kind), text(row.source_name) || text(row.authors)].filter(Boolean).join(' · ');
      const about = text(row.summary);
      return `<li>${cell(title(row))}${by ? ` <small>${html(by)}</small>` : ''}${about ? `<p>${html(about.length > 240 ? `${about.slice(0, 239)}…` : about)}</p>` : ''}</li>`;
    })
    .join('')}</ol><p class="note">Week of ${html(text(week.week))}.</p>`;
}
