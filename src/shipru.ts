/**
 * Shipru, the runner: what it landed, what it holds now, what stopped and why, and which models did the work. Reads
 * Shipru's own record; its work in flight is its slice of the Work board.
 */
import { type Tile, table, top, usd } from './blocks.ts';
import { notes } from './notes.ts';
import { html } from './page.ts';
import { pairs } from './pairs.ts';
import { fresh, instant, type Json, list, num, object, text } from './record.ts';
import { steps } from './steps.ts';
import { type SwitchForm, switches } from './switches.ts';
import { writers } from './writers.ts';

/** Shipru writes every few minutes; past an hour its record says nothing about now. Home and Delivery use the same. */
export const SHIPRU_MAX_MS = 3_600_000;
export const SHARE = 'ops/checks/issue-ledger/share.json';
const DAY_MS = 86_400_000;

/**
 * Why Shipru stopped an issue, what happens next and who does it. A reason this page does not know is named, never
 * guessed.
 */
const NEXT: Record<string, string> = {
  turned_down: 'The review refused it twice. The lead of its track writes a smaller or a different issue.',
  used_up: 'Its tries are used up. The lead of its track rewrites or splits it.',
  no_agent:
    "No model was free to take it. Shipru's owner checks its model list; the issue is taken again once one is free.",
  out_of_attempts:
    'Every try failed. A person reads its last comment on the issue, then rewrites or splits the issue and marks it ready.',
};

const CAUSES = new Map([
  ['turned_down', 'the review refused it too often'],
  ['out_of_attempts', 'every try failed'],
  ['unready', 'the start label was taken off'],
  ['no_agent', 'no model was free'],
  ['taken_over', 'a person took it over'],
  ['used_up', 'its tries were used up'],
]);

const WITHDRAWN = 'withdrawn after a draft';

function cause({ why, stage }: Json): string {
  if (why == null || why === '') return stage === 'withdrawn' ? WITHDRAWN : 'not recorded';
  if (typeof why === 'string') return CAUSES.get(why) ?? why.replaceAll('_', ' ');
  const issue = text(object(why).issue);
  return issue ? `the issue's text: ${issue.replaceAll('_', ' ')}` : 'not readable';
}

// A withdrawal before any draft was never work, so it is no stop.
const isStop = (row: Json) => row.stage === 'stopped' || (row.stage === 'withdrawn' && (num(row.drafts) ?? 0) > 0);

function stopGroup(row: Json) {
  if (row.stage === 'withdrawn') return WITHDRAWN;
  if (row.why === 'unready') return 'start label taken off';
  if (row.why === 'taken_over') return 'taken over by a person';
  if (row.issue_state === 'completed' || row.issue_state === 'not_planned') return 'other';
  return 'action';
}

function nextStep(row: Json, why: string): string {
  if (text(object(row.why).issue)) return "The issue's text has to be repaired, then it is marked ready again.";
  return text(NEXT[text(row.why)]) || `Not known for "${why}": its last comment on the issue says what went wrong.`;
}

const at = (value: unknown): number | undefined => {
  const moment = Date.parse(text(value));
  return Number.isNaN(moment) ? undefined : moment;
};

const newest = (a: Json, b: Json) => (at(b.ended) ?? 0) - (at(a.ended) ?? 0);

function weeklyStops(latest: Map<string, Json>, now: Date): string {
  const end = now.getTime();
  let finished = 0;
  const stopped: Json[] = [];
  for (const [item, row] of latest) {
    if (row.stage !== 'landed' && row.stage !== 'stopped') continue;
    const ended = instant(row.ended);
    if (ended === undefined) return '<p>Not known: a finished issue lacks a valid end time.</p>';
    if (ended < end - 7 * DAY_MS || ended > end) continue;
    if (!item.trim()) return '<p>Not known: a finished issue lacks an item.</p>';
    finished++;
    if (row.stage === 'stopped') stopped.push(row);
  }
  return (
    `<p class="note">${stopped.length} of ${finished} finished issues stopped</p>` +
    table(
      ['Cause', 'Issues', 'Newest'],
      [...Map.groupBy(stopped.sort(newest), cause)]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([why, group]) => ({ cells: [why, String(group.length), text(group[0]?.item)] })),
      'Nothing stopped in the last 7 days.',
    )
  );
}

/** What Shipru did since `from`: landed, its longest idle stretch, and its reviews open now with the oldest. */
export type Night = {
  landed: number;
  idle?: { minutes: number; from: number; to: number };
  reviews: number;
  oldestMinutes?: number;
};
/** Shown only from this long: shorter gaps between tries are how Shipru works, not idleness. */
const IDLE_MIN_MINUTES = 30;
/** A run in these stages has its pull request open for review or merging, as on the Work board. */
const IN_REVIEW = new Set(['reviewing', 'landing']);

/**
 * Shipru's night from its issue rows: an issue counts as landed when it landed inside the night, Shipru was idle while
 * no run was open, and a review is open while a run in review has not ended. Each run is one row from taken to ended.
 */
export function night(record: Json, from: number, now: Date): Night {
  const end = now.getTime();
  const runs = list(record.rows).filter((row) => row.table === 'issue');
  const landed = runs.filter((row) => {
    const ended = at(row.ended);
    return text(row.stage) === 'landed' && ended !== undefined && ended > from && ended <= end;
  }).length;
  // The busy spans, clipped to the night and merged in order; the idle stretches lie between them.
  const spans = runs
    .map((row): [number, number] => [Math.max(at(row.taken) ?? end, from), Math.min(at(row.ended) ?? end, end)])
    .filter(([start, stop]) => start < stop)
    .sort((a, b) => a[0] - b[0]);
  let idle: Night['idle'];
  let cursor = from;
  for (const [start, stop] of [...spans, [end, end] as [number, number]]) {
    if (
      start > cursor &&
      start - cursor >= IDLE_MIN_MINUTES * 60_000 &&
      (!idle || start - cursor > idle.minutes * 60_000)
    )
      idle = { minutes: Math.round((start - cursor) / 60_000), from: cursor, to: start };
    cursor = Math.max(cursor, stop);
  }
  const open = runs.filter((row) => IN_REVIEW.has(text(row.stage)) && at(row.ended) === undefined);
  const oldest = Math.min(...open.map((row) => at(row.taken) ?? end));
  return {
    landed,
    ...(idle ? { idle } : {}),
    reviews: open.length,
    ...(open.length ? { oldestMinutes: Math.round((end - oldest) / 60_000) } : {}),
  };
}

type Share = { rows: { day: string; author: number; merged: number; percent: string }[]; problem?: string };
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The ledger owns the window and lists Pacific days newest first. Only the tile needs today's date. */
export function shareDays(found: Json, now: Date): Share {
  const { generated_utc, rows } = found;
  const written = instant(generated_utc);
  if (written === undefined || written > now.getTime())
    return { rows: [], problem: 'missing or invalid share timestamp' };
  const read = fresh({ generated_utc, rows }, now, 3 * 3_600_000, 'share record', { rows: 'list' });
  if (read.problem) return { rows: [], problem: read.problem };
  const days: Share['rows'] = [];
  for (const row of list(rows)) {
    const day = text(row.day);
    if (instant(`${day}T00:00:00Z`) === undefined) return { rows: [], problem: 'invalid share day' };
    const { author, merged } = row;
    if (!count(author) || !count(merged))
      return { rows: [], problem: 'merge counts must be non-negative whole numbers' };
    if (author > merged) return { rows: [], problem: 'Shipru count exceeds all merges' };
    const percent = merged ? `${Math.round((100 * author) / merged)}%` : 'nothing merged';
    days.push({ day, author, merged, percent });
  }
  return days.length ? { rows: days } : { rows: [], problem: 'no share rows' };
}

function modelCost(row: Json): string {
  const cost = num(row.usd);
  const unknown = num(row.unknown_cost);
  const { sessions } = row;
  const comparison = row.table === 'compare';
  const allUnknown = count(sessions) && unknown === sessions;
  if (cost === 0 && unknown !== undefined && unknown > 0 && (comparison || allUnknown)) return 'on a plan';
  if (comparison) return usd(cost);
  if (cost === undefined || cost < 0 || !count(unknown) || !count(sessions) || unknown > sessions) return 'not known';
  const amount = `$${cost.toFixed(2)}`;
  return unknown > 0 && unknown < sessions ? `${amount}, ${unknown} of ${sessions} sessions not known` : amount;
}

export function page(
  record: Json,
  work: string,
  components: string,
  now: Date,
  share = shareDays({}, now),
  form?: SwitchForm,
): string {
  const read = fresh(record, now, SHIPRU_MAX_MS, 'Shipru record', { rows: 'list' });
  const rows = read.problem ? [] : list(read.value.rows);
  const issues = rows.filter((row) => row.table === 'issue');
  const ended = (row: Json, span: number): boolean => {
    const when = at(row.ended);
    return when !== undefined && when <= now.getTime() && now.getTime() - when <= span;
  };
  // One row per issue, its latest try: an issue tried three times is one issue, and lands once.
  const latest = new Map<string, Json>();
  for (const row of issues) {
    const seen = latest.get(text(row.item));
    if (seen) {
      const taken = at(row.taken);
      const previous = at(seen.taken);
      if (isStop(row) && isStop(seen) && (taken === undefined || previous === undefined || taken === previous)) {
        if (newest(row, seen) > 0) continue;
      } else if ((taken ?? 0) < (previous ?? 0)) continue;
    }
    latest.set(text(row.item), row);
  }
  const landed = [...latest.values()].filter((row) => text(row.stage) === 'landed' && ended(row, DAY_MS));
  const stopped = [...latest.values()].filter((row) => isStop(row) && ended(row, DAY_MS));
  const groups = Map.groupBy(stopped.sort(newest), stopGroup);
  const action = groups.get('action') ?? [];
  groups.delete('action');
  const other = stopped.length - action.length;
  const needNobody = other === 1 ? 'needs nobody' : 'need nobody';
  const breakdown = [...groups]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([kind, rows]) => `${rows.length} ${kind}`)
    .join(', ');
  const summary = other ? `<p class="note">${other} ${needNobody}: ${breakdown}.</p>` : '';
  const open = [...latest.values()].filter((row) => !text(row.ended) && text(row.stage) !== 'ready');
  const waiting = [...latest.values()].filter((row) => !text(row.ended) && text(row.stage) === 'ready');
  const unknown = read.problem ? 'not known' : undefined;
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const first = share.rows[0];
  const current = first?.day === today ? first : undefined;
  const numbers: Tile[] = [
    { label: 'Landed, last 24 hours', value: unknown ?? String(landed.length), note: 'merged into main' },
    { label: 'Being worked on now', value: unknown ?? String(open.length), note: 'drafting, checking or in review' },
    { label: 'Waiting to be taken', value: unknown ?? String(waiting.length), note: 'marked ready' },
    {
      label: 'Stopped, last 24 hours',
      value: unknown ?? String(action.length),
      note: read.problem ? '' : `${other} more ${needNobody}`,
      tone: read.problem ? 'unknown' : action.length ? 'bad' : 'good',
    },
    {
      label: 'Share of merged changes today',
      value: current ? current.percent : share.problem ? 'Not known' : 'Not known: no row for today yet',
      note: current ? `${current.author} of ${current.merged}` : '',
    },
  ];
  const said = read.problem
    ? "Shipru's work is not known."
    : `Shipru landed ${landed.length} in the last 24 hours; ${open.length} being worked on, ${waiting.length} waiting, ${action.length} stopped.`;
  const stops = table(
    ['Issue', 'Stopped', 'Why', 'Next step'],
    action.map((row) => {
      const why = cause(row);
      return {
        cells: [
          text(row.item).split(':')[0] ?? '',
          text(row.ended).slice(0, 16).replace('T', ' '),
          why,
          nextStep(row, why),
        ],
        tone: 'bad' as const,
      };
    }),
    read.problem ? 'Not known: see the reason above.' : 'None needs anyone.',
  );
  const models = table(
    ['Model', 'Role', 'Sessions', 'Landed', 'Minutes per session', 'Cost'],
    rows
      .filter((row) => row.table === 'model')
      .map((row) => {
        const { sessions, landed, ended } = row;
        const minutes = num(row.minutes);
        const finished =
          count(landed) && count(ended) && landed <= ended ? `${landed} of ${ended} finished` : 'not known';
        const average =
          count(sessions) && sessions > 0 && minutes !== undefined && minutes >= 0
            ? String(Math.round(minutes / sessions))
            : 'not known';
        return {
          cells: [
            text(row.model),
            text(row.role),
            count(sessions) ? String(sessions) : 'not known',
            row.role === 'reviewer' ? '–' : finished,
            sessions === 0 ? '–' : average,
            modelCost(row),
          ],
        };
      }),
    read.problem ? 'Not known: see the reason above.' : 'No model has run yet.',
  );
  const comparison = table(
    ['Model', 'Solved', 'Minutes', 'Cost'],
    rows
      .filter((row) => row.table === 'compare')
      .sort((a, b) => (num(b.solved) ?? 0) - (num(a.solved) ?? 0) || (num(a.minutes) ?? 0) - (num(b.minutes) ?? 0))
      .map((row) => ({
        cells: [
          text(row.model),
          `${num(row.solved) ?? 0} of ${num(row.of) ?? 0}`,
          String(num(row.minutes) ?? 0),
          modelCost(row),
        ],
      })),
    read.problem ? 'Not known: see the reason above.' : 'No comparison yet.',
  );
  return [
    top(said, 'plain', numbers, { problems: [read.problem] }),
    '<p class="note">Shipru takes issues marked ready, drafts the change, checks it, has it reviewed and merges it. This page shows what it landed, what it holds now and what stopped.</p>',
    switches(rows, form),
    `<h2>Stopped in the last 24 hours</h2>${summary}${stops}`,
    '<h2>Why issues stopped, last 7 days</h2>',
    read.problem ? '<p>Not known: see the reason above.</p>' : weeklyStops(latest, now),
    `<h2>Work in flight</h2>${work}`,
    read.problem ? '' : steps(rows, now),
    '<h2>Share of merged changes, day by day</h2>',
    `<p class="note">${html("Without the changes that only follow a release, and without the plan's own repository.")}</p>`,
    table(
      ['Day', 'By Shipru', 'All', 'Share'],
      share.rows.map(({ day, author, merged, percent }) => ({ cells: [day, String(author), String(merged), percent] })),
      `Not known: ${share.problem}`,
    ),
    `<h2>Models</h2><p class="note">${html("These totals go back as far as Shipru's record, beyond a single day.")}</p>${models}`,
    `<h2>Which model solves most</h2><p class="note">${html('Every night each model tries issues that were solved before. A task counts as solved when the tests of the real change pass.')}</p>${comparison}`,
    read.problem ? '' : writers(rows, now),
    read.problem ? '' : pairs(rows),
    read.problem ? '' : notes(rows),
    read.problem ? '' : `<p class="note">${html(text(read.value.summary))}</p>`,
    components,
  ].join('');
}
