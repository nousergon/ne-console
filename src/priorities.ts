/**
 * Priorities: every open track with its goal and its highest priorities, and the 3 to 5 tracks this week focuses on,
 * each with its issues on the week's plan and their score. A track is an issue in the plan repository; the hourly issue
 * ledger copies its goal, its priorities (bullets in the issue's own text) and whether it carries the focus label.
 */
import { heading, type Tile, type Tone, table, top } from './blocks.ts';
import { current, type Entry, plans, WEEK } from './cycle.ts';
import { html } from './page.ts';
import { PLAN, PLAN_MAX_MS } from './plan.ts';
import { fresh, type Json, json, list, num, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The open priorities a track shows before the rest go behind "more". */
export const SHOWN = 5;
/** How many tracks a week may focus on. */
export const FOCUS = { least: 3, most: 5 } as const;

export type Read = { plan: Json; week?: Json; problem?: string };

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { plan: {}, problem: 'No records bucket is set.' };
  const [plan, week] = await Promise.all([json(s3, PLAN), json(s3, WEEK)]);
  return { plan, week };
}

type Priority = { text: string; state: string };
type Track = {
  key: string;
  title: string;
  url: string;
  rank: number;
  goal: string;
  focus: boolean | undefined;
  priorities: Priority[] | undefined;
};

function track(row: Json): Track {
  const raw = row.priorities;
  const priorities = Array.isArray(raw)
    ? raw.flatMap((one): Priority[] => {
        const value = one as Json;
        const said = text(value?.text).trim();
        return said ? [{ text: said, state: text(value?.state) || 'open' }] : [];
      })
    : undefined;
  return {
    key: text(row.track),
    title: text(row.title) || text(row.track),
    url: text(row.url),
    rank: num(row.rank) ?? Number.POSITIVE_INFINITY,
    goal: text(row.goal).trim(),
    focus: typeof row.focus === 'boolean' ? row.focus : undefined,
    priorities,
  };
}

/** A priority's text with its Markdown links kept only when they go to an https address; everything is escaped. */
function line(said: string): string {
  const out: string[] = [];
  let at = 0;
  for (const found of said.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    out.push(html(said.slice(at, found.index)));
    const href = URL.parse(found[2] ?? '');
    const label = html(found[1] ?? '');
    out.push(
      href?.protocol === 'https:' && !href.username && !href.password
        ? `<a href="${html(href.href)}" target="_blank" rel="noopener">${label}</a>`
        : label,
    );
    at = (found.index ?? 0) + found[0].length;
  }
  out.push(html(said.slice(at)));
  return out.join('');
}

/** A focus track's week: its issues on the plan in force, or why they are not known. A waiting track has none. */
type Week = { entries: Entry[] } | { unknown: string } | undefined;

function block(one: Track, week: Week): string {
  const name = one.url.startsWith('https://')
    ? `<a href="${html(one.url)}" target="_blank" rel="noopener">${html(one.title)}</a>`
    : html(one.title);
  const goal = one.goal ? `<p>${html(one.goal)}</p>` : '<p class="note">No goal written yet.</p>';
  let bullets = '<p class="note">Not known: the record has no priorities for this track.</p>';
  if (one.priorities !== undefined) {
    const open = one.priorities.filter((p) => p.state === 'open');
    const shown = open.slice(0, SHOWN).map((p) => `<li>${line(p.text)}</li>`);
    const rest = open.slice(SHOWN).map((p) => `<li>${line(p.text)}</li>`);
    const done = one.priorities.length - open.length;
    bullets = open.length
      ? `<ul>${shown.join('')}</ul>${rest.length ? `<details><summary>${rest.length} more</summary><ul>${rest.join('')}</ul></details>` : ''}`
      : '<p class="note">No open priority written yet.</p>';
    if (done) bullets += `<p class="note">${html(`${done} done or dropped.`)}</p>`;
  }
  let work = '';
  if (week !== undefined && 'unknown' in week) {
    work = `<p class="note">${html(`Not known: this week's issues, because ${week.unknown}`)}</p>`;
  } else if (week !== undefined) {
    const { entries } = week;
    const expected = entries.filter((row) => !row.added);
    const finished = expected.filter((row) => row.state === 'finished').length;
    const score = expected.length ? `${Math.round((100 * finished) / expected.length)}%` : '–';
    work = `<p class="note">${html(`This week: ${finished} of ${expected.length} expected issues finished (${score}); ${entries.length - expected.length} added.`)}</p>${table(
      ['Issue', 'State'],
      entries.map((row) => ({
        cells: [{ text: row.title || row.item, href: row.url }, row.state],
        ...(row.state === 'finished' ? { tone: 'good' as const } : {}),
      })),
      'No issue on this week\u2019s plan for this track yet.',
    )}`;
  }
  const unsure = one.focus === undefined ? '<p class="note">Not known: whether this track is in focus.</p>' : '';
  return `<h3>${name}</h3>${unsure}${goal}${bullets}${work}`;
}

export function page(found: Read, now: Date): string {
  if (found.problem) return top(found.problem, 'unknown', []);
  const plan = fresh(found.plan, now, PLAN_MAX_MS, 'plan record', { rows: 'list' });
  // Without a current track record nothing below can be said: no count, no list, only the reason.
  if (plan.problem) return top('The priorities are not known.', 'unknown', [], { problems: [plan.problem] });
  const open = list(plan.value.rows).filter((row) => row.table === 'track' && text(row.state) === 'open');
  // Once the ledger writes priorities at all, a track without them is on its way out and is not shown.
  const written = open.some((row) => Array.isArray(row.priorities));
  // Every check counts all open tracks; only the lists below leave the hidden ones out.
  const all = open.map(track).sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title));
  const shown = new Set(open.filter((row) => !written || Array.isArray(row.priorities)).map((row) => text(row.track)));
  const hidden = all.length - all.filter((one) => shown.has(one.key)).length;
  const week = plans(found.week, now, PLAN_MAX_MS);
  const { plan: inForce } = current(week, now);
  const byTrack = inForce ? Map.groupBy(inForce.entries, (row) => row.track) : undefined;
  const focusKnown = all.every((one) => one.focus !== undefined);
  const focus = all.filter((one) => one.focus === true);
  const waiting = all.filter((one) => one.focus !== true && shown.has(one.key));
  const noGoal = all.filter((one) => !one.goal).length;
  const offTrack = inForce ? inForce.entries.filter((row) => !focus.some((one) => one.key === row.track)).length : 0;
  const weekUnknown = week.problem ?? (inForce ? undefined : "no week's plan has started");
  const weekOf = (one: Track): Week =>
    weekUnknown !== undefined ? { unknown: weekUnknown.replace(/\.$/, '') } : { entries: byTrack?.get(one.key) ?? [] };

  const tiles: Tile[] = [
    {
      label: 'Focus tracks this week',
      value: !focusKnown ? '–' : String(focus.length),
      note: `target ${FOCUS.least} to ${FOCUS.most}`,
      tone: !focusKnown ? 'unknown' : focus.length < FOCUS.least || focus.length > FOCUS.most ? 'bad' : 'good',
    },
    {
      label: 'Open tracks without a goal',
      value: String(noGoal),
      note: `of ${all.length} open tracks`,
      tone: noGoal ? 'bad' : 'good',
    },
    {
      label: "Week's issues outside the focus tracks",
      value: weekUnknown !== undefined || !focusKnown ? '–' : String(offTrack),
      note: inForce
        ? `of ${inForce.entries.length} on ${inForce.name}${focusKnown ? '' : '; which tracks are in focus is not known'}`
        : (weekUnknown ?? ''),
      tone: weekUnknown !== undefined || !focusKnown ? 'unknown' : offTrack ? 'bad' : 'good',
    },
  ];
  const tone: Tone = 'good';
  const said = `${all.length} open track${all.length === 1 ? '' : 's'}; ${focusKnown ? `${focus.length} in focus this week` : 'which are in focus is not known'}.`;
  return [
    top(said, tone, tiles, { problems: [week.problem] }),
    '<p class="note">Each track is one goal. The week focuses on 3 to 5 tracks, and only their work gets issues; the other tracks wait, their priorities written in the track itself. Red means a week without 3 to 5 focus tracks, a track without a goal, or an issue on the week\u2019s plan outside its focus tracks.</p>',
    heading('This week\u2019s focus'),
    focus.length
      ? focus
          .filter((one) => shown.has(one.key))
          .map((one) => block(one, weekOf(one)))
          .join('')
      : `<p>${html(focusKnown ? 'No track is marked as this week\u2019s focus.' : 'Not known: the record does not say which tracks are in focus.')}</p>`,
    heading('Waiting tracks'),
    hidden
      ? `<p class="note">${html(`${hidden} open track${hidden === 1 ? ' has' : 's have'} no priorities written and ${hidden === 1 ? 'is' : 'are'} not shown.`)}</p>`
      : '',
    waiting.length ? waiting.map((one) => block(one, undefined)).join('') : '<p>No other open track.</p>',
  ].join('');
}
