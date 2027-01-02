/**
 * Media: the daily system-design drills, and the week's five readings and five videos or podcasts. A daily job writes
 * one record a drill and the reading-list job one index a week for each list; this page only reads them. It is the
 * one page about the reader's own learning, not a running system.
 */
import { readFile } from 'node:fs/promises';
import { type Cell, cell, type Tile, type Tone, top, verdict } from './blocks.ts';
import { replace } from './file.ts';
import { markdown } from './markdown.ts';
import { away, html } from './page.ts';
import { instant, type Json, list, missing, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The reading list's weekly index. */
export const INDEX = 'ops/reading-list/index.json';
/** The watch list's state: every candidate video, talk, podcast or course, and each week's picks by id. */
export const WATCH = 'ops/reading-list/watch/state.json';
/** The index is written each Sunday; past this many days it is a week late. */
const LATE_DAYS = 8;
/** The list picks this many readings a week. */
const PICKS = 5;

const filled = (value: unknown) => text(value).trim() !== '';
/** What each field of a record must be. A record with a field that is not counts as not read, whichever it is. */
const REFERENCE = {
  title: filled,
  url: (value: unknown) => /^https:\/\//.test(text(value)) && URL.canParse(text(value)),
  note: (value: unknown) => value === undefined || typeof value === 'string',
};
const DRILL = {
  number: Number.isSafeInteger,
  title: filled,
  day: (value: unknown) => instant(`${text(value)}T00:00:00Z`) !== undefined,
  markdown: filled,
  references: (value: unknown) =>
    value === undefined || (Array.isArray(value) && value.every((one) => fits(one, REFERENCE))),
  imported: (value: unknown) => typeof value === 'boolean',
};
const fits = (value: unknown, form: Record<string, (field: unknown) => boolean>): boolean =>
  Object.entries(form).every(([name, right]) => right(object(value)[name]));

type Drill = {
  number: number;
  title: string;
  day: string;
  markdown: string;
  references?: { title: string; url: string; note?: string }[];
  imported: boolean;
};
/** The drills that could be read, the newest first, and the numbers of those that could not. */
export type Drills = { drills: Drill[]; unread: number[] } | { problem: string };
type Lists = { index?: Json; watch?: Json; problem?: string };
export type Read = Lists & { drills: Drills };

/** A drill never changes once it is written, so each is read once. */
const kept = new WeakMap<S3, Map<string, Drill>>();

function drill(body: string, number: number): Drill {
  const record = object(JSON.parse(body));
  if (record.number !== number || !fits(record, DRILL)) throw new Error('not a drill');
  return record as Drill;
}

async function readDrills(s3: S3 | undefined, prefix: string | undefined): Promise<Drills> {
  if (!prefix) return { problem: 'The drills are not shown: the setting CONSOLE_DRILLS is missing.' };
  if (s3 === undefined) return { problem: 'No records bucket is set, so the drills cannot be read.' };
  const keys = await s3.list(prefix).then(
    (found) => found.map(({ key }) => key).filter((key) => /^\d+\.json$/.test(key.slice(prefix.length))),
    () => undefined,
  );
  if (keys === undefined) return { problem: 'The drills could not be read.' };
  const known = kept.get(s3) ?? new Map<string, Drill>();
  kept.set(s3, known);
  const unread: number[] = [];
  const newest = new Map<number, Drill>();
  await Promise.all(
    keys.map(async (key) => {
      const number = Number.parseInt(key.slice(prefix.length), 10);
      try {
        known.set(key, known.get(key) ?? drill(await s3.get(key), number));
      } catch {
        unread.push(number);
      }
    }),
  );
  for (const key of keys) {
    const one = known.get(key);
    const other = one && newest.get(one.number);
    if (one && (!other || other.day < one.day)) newest.set(one.number, one);
  }
  return {
    drills: [...newest.values()].sort((a, b) => b.day.localeCompare(a.day) || b.number - a.number),
    unread: unread.sort((a, b) => b - a),
  };
}

/** The form that ticks a drill reviewed or takes the tick back. */
export const DRILL_PATH = '/own/media/drill';

/** The reader's ticks, by drill number: reviewed or not, by whom and when. A tick overrides a drill's `imported`. */
type Tick = { reviewed: boolean; by: string; at: string };
export type Ticks = { ticks: Map<number, Tick> } | { problem: string };

/** The ticks file; a missing file is no ticks yet, a file that can't be parsed is a problem, never an empty list. */
export async function readTicks(path: string): Promise<Ticks> {
  let body: string;
  try {
    body = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ticks: new Map() };
    return { problem: 'The ticks could not be read.' };
  }
  try {
    const found = JSON.parse(body);
    const ticks = new Map<number, Tick>();
    if (typeof found !== 'object' || found === null || Array.isArray(found)) throw new Error('not an object');
    for (const [key, value] of Object.entries(found)) {
      const one = object(value);
      const number = Number(key);
      if (!Number.isSafeInteger(number) || typeof one.reviewed !== 'boolean' || !filled(one.by) || !filled(one.at))
        throw new Error('not a tick');
      ticks.set(number, { reviewed: one.reviewed, by: text(one.by), at: text(one.at) });
    }
    return { ticks };
  } catch {
    return { problem: 'The ticks could not be read.' };
  }
}

/** One tick at a time in this process, so two ticks never read the same old file and lose one another. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Tick drill `number` reviewed or not. It refuses to write over a file it can't read (the ticks in it would be lost)
 * and a number that is no drill.
 */
export function tick(
  path: string,
  drills: Drills,
  number: number,
  reviewed: boolean,
  by: string,
  now: Date,
): Promise<'saved' | 'unreadable' | 'unknown_drill'> {
  const run = queue.then(async () => {
    if ('problem' in drills || !drills.drills.some((one) => one.number === number)) return 'unknown_drill' as const;
    const found = await readTicks(path);
    if ('problem' in found) return 'unreadable' as const;
    found.ticks.set(number, { reviewed, by, at: now.toISOString() });
    await replace(path, Object.fromEntries([...found.ticks].sort(([a], [b]) => a - b)));
    return 'saved' as const;
  });
  queue = run.catch(() => undefined);
  return run;
}

export async function read(s3: S3 | undefined, prefix?: string): Promise<Read> {
  const [lists, drills] = await Promise.all([readLists(s3), readDrills(s3, prefix)]);
  return { ...lists, drills };
}

async function readLists(s3: S3 | undefined): Promise<Lists> {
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

/** A drill's button: Reviewed on an open one, Not yet on a reviewed one. */
function button(action: string | undefined, number: number, reviewed: boolean): string {
  if (!action) return '';
  return `<form method="post" action="${html(action)}" class="tick"><input type="hidden" name="number" value="${number}"><input type="hidden" name="reviewed" value="${reviewed ? 'no' : 'yes'}"><button>${reviewed ? 'Not yet' : 'Reviewed'}</button></form>`;
}

/** One row: the plain-text view keeps the summary, which is the number and the title, and leaves the rest out. */
function row(one: Drill, form = ''): string {
  const references = (one.references ?? []).map(
    ({ title: name, url, note }) => `${away(url, name)}${note ? ` (${html(note)})` : ''}`,
  );
  return `<div class="drill"><details id="drill-${one.number}"><summary>${one.number}. ${html(one.title)}</summary><article>${markdown(one.markdown)}</article></details><small>${[html(one.day), ...references].join(' · ')}</small>${form}</div>`;
}

/**
 * Every drill that is not reviewed. One that was imported was reviewed before it came here, unless a tick says it is
 * not; a tick says so for any drill. With ticks that can't be read, no drill counts as ticked and no button is shown.
 */
function drilled(found: Drills, ticks: Ticks, action?: string): string {
  const heading = '<h2>Daily drills</h2>';
  if ('problem' in found) return `${heading}<p>${html(found.problem)}</p>`;
  const marks = 'ticks' in ticks ? ticks.ticks : new Map<number, Tick>();
  const form = 'ticks' in ticks ? action : undefined;
  const done = (one: Drill) => marks.get(one.number)?.reviewed ?? one.imported;
  const reviewed = found.drills.filter(done);
  const open = found.drills.filter((one) => !done(one));
  if (!found.drills.length && !found.unread.length) return `${heading}<p>No drill has been written yet.</p>`;
  return [
    heading,
    ...found.unread.map((number) => `<p>drill ${number} could not be read</p>`),
    'problem' in ticks ? `<p>${html(ticks.problem)} Every drill that was not imported is shown as open.</p>` : '',
    ...open.map((one) => row(one, button(form, one.number, false))),
    open.length || found.unread.length ? '' : '<p>Every drill is reviewed.</p>',
    `<details class="drill" id="drills-reviewed"><summary>Reviewed: ${reviewed.length}</summary><aside>${reviewed.map((one) => row(one, button(form, one.number, true))).join('')}</aside></details>`,
  ].join('');
}

export function page(found: Read, now: Date, ticks: Ticks = { ticks: new Map() }, action?: string): string {
  return drilled(found.drills, ticks, action) + lists(found, now);
}

function lists(found: Lists, now: Date): string {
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
