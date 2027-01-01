/**
 * Plan: what each track works on now, what is done and what comes next. A track is an issue in the plan repository and
 * its items are that issue's sub-issues; the hourly issue ledger publishes them with each item's state, so "done" is
 * the ledger's done: closed with proof.
 */
import { type Cell, day, heading, type Tile, type Tone, table, top, verdict, worst } from './blocks.ts';
import { line, type Series } from './chart.ts';
import { current, days, type Entry, ended as over, type Plan, pacific, WEEK } from './cycle.ts';
import { html } from './page.ts';
import { clock, fresh, itemReview, type Json, json, list, num, standing, text } from './record.ts';
import type { S3 } from './s3.ts';
import { SPRINTS, snapshots } from './sprints.ts';

/** The ledger's verdict: whether its books balance. */
export const LEDGER = 'ops/checks/issue-ledger/latest.json';
/** The tracks and their items, written by the same hourly run. */
export const PLAN = 'ops/checks/issue-ledger/rows.json';
/** The ledger runs hourly; past two hours its plan is not known. */
export const PLAN_MAX_MS = 2 * 3_600_000;
const WEEK_MS = 7 * 86_400_000;
const NOW_SHOWN = 2;

export type Read = { ledger: Json; plan: Json; week?: Json; sprints?: Json; problem?: string };

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { ledger: {}, plan: {}, problem: 'No records bucket is set.' };
  const [ledger, plan, week, sprints] = await Promise.all([
    json(s3, LEDGER),
    json(s3, PLAN),
    json(s3, WEEK),
    json(s3, SPRINTS),
  ]);
  return { ledger, plan, week, sprints };
}

export function trackTitles(rows: Json[]) {
  const titles = new Map<string, string>();
  for (const row of rows) {
    if (row.table !== 'track') continue;
    const key = text(row.track);
    const title = text(row.title).trim();
    const previous = titles.get(key);
    // A missing or conflicting title must not be replaced by another row's title.
    titles.set(key, previous === undefined || previous === title ? title : '');
  }
  return titles;
}

type Track = { row: Json; items: Json[]; done: number; planned: number; moving: boolean; late: boolean };

const link = (row: Json, name: string): Cell => {
  const url = text(row.url);
  return url ? { text: name, href: url } : name;
};
// One open blocker links to its issue; several are listed by name, so no name ever links to another issue.
const blockedBy = (row: Json): Cell => {
  const open = list(row.blockers);
  if (open.length === 1) return link(open[0] as Json, text(row.waits_for));
  if (open.length > 1) return { text: `blocked by ${open.length} open issues`, more: text(row.waits_for) };
  return `waits for ${text(row.waits_for) || 'something not named'}`;
};
const named = (row: Json): string => text(row.title) || text(row.item) || text(row.track);
const time = (value: unknown): number => {
  const at = new Date(text(value)).getTime();
  return Number.isNaN(at) ? 0 : at;
};

function tracks(rows: Json[], now: Date): Track[] {
  const today = day(now);
  return rows
    .filter((row) => row.table === 'track' && text(row.state) === 'open')
    .map((row) => {
      const items = rows
        .filter((item) => item.table === 'item' && item.track === row.track)
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
      const planned = items.filter((item) => item.state !== 'dropped').length;
      const done = items.filter((item) => item.state === 'done').length;
      const open = planned - done;
      const due = text(row.due);
      return {
        row,
        items,
        done,
        planned,
        moving: items.some((item) => item.state === 'in progress'),
        late: open > 0 && due !== '' && due < today,
      };
    });
}

const percent = (part: number, whole: number): string => (whole ? `${Math.round((100 * part) / whole)}%` : '–');
const finished = (some: Entry[]): number => some.filter((row) => row.state === 'finished').length;
export const planTime = (at: number) =>
  clock(new Date(at))
    .replace(/^\w+, /, '')
    .replace(':00 ', ' ');

export const score = (entries: Entry[]) => {
  const expected = entries.filter((row) => !row.added);
  const added = entries.filter((row) => row.added);
  const done = finished(expected);
  const value = percent(done, expected.length);
  return {
    expected,
    added,
    value,
    summary: `${done} of ${expected.length} planned finished (${value}); ${finished(added)} of ${added.length} added`,
    note: `${done} of ${expected.length} expected finished`,
  };
};

type Week = { tile: Tile; previous?: Tile; html: string };

const unknownWeek = (why: string): { tile: Tile; html: string } => ({
  tile: { label: "Week's plan score", value: '–', note: why, tone: 'unknown' },
  html: `${heading("This week's plan")}<p class="note">${html(`Not known: ${why}`)}</p>`,
});

function burnUp(plan: Plan, expected: number, closes: number[], now: Date): string {
  const today = pacific(now);
  const dates = [...days(plan)];
  const closed = closes.map(pacific).sort();
  const actual: Series['points'] = [];
  const pace: Series['points'] = [];
  let done = 0;
  for (const [index, date] of dates.entries()) {
    // For a one-day plan the only point is its due-day target.
    const need = dates.length === 1 ? expected : (expected * index) / (dates.length - 1);
    pace.push([date, need]);
    if (date > today) continue;
    for (let next = closed[done]; next !== undefined && next <= date; next = closed[done]) done++;
    actual.push([date, done]);
  }
  const [by, need] = pace[actual.length - 1] ?? [plan.due, expected];
  const late = closed.filter((date) => date > plan.due).length;
  const chart = line(
    "Week's plan burn-up",
    [
      { name: 'Finished', points: actual },
      { name: 'Straight pace', points: pace },
    ],
    '',
    [],
    { minDays: 1 },
  );
  const summary = `${done} of ${expected} finished by ${by}; the straight pace needs ${Number(need.toFixed(1))}${late ? `; ${late} finished after the due day` : ''}`;
  return `${chart}<p class="note">${html(summary)}</p>`;
}

/**
 * The newest week's plan and its score: expected issues are those on the plan's milestone when it started, and the
 * score is the share of them closed as completed. One closed as not planned stays expected; one added later is
 * counted apart, so the score cannot be raised by adding easy work or lowered by dropping hard work.
 */
function week(found: Read, titles: Map<string, string>, now: Date): Week {
  const { read, scores, problem } = snapshots(found.sprints, now, found.week);
  // The plan in force is the newest that has started; next week's, made early, waits for its start.
  const { plan, previous } = current(read, now);
  if (read.problem || plan === undefined) return unknownWeek(read.problem ?? "No week's plan has started.");
  const { name, starts, due, entries } = plan;
  const weekScore = scores.get(starts);
  if (!weekScore) return unknownWeek(problem ?? 'No matching sprint was recorded.');
  const { expected, added } = weekScore;
  const closes = expected.flatMap((row) => (row.state === 'finished' && row.closed !== undefined ? [row.closed] : []));
  const dropped = (some: Entry[]): number => some.filter((row) => row.state === 'not planned').length;
  const ended = over(plan, now);
  const groups = Map.groupBy(entries, (row) => row.track);
  const expectedByTrack = Map.groupBy(expected, (row) => row.track);
  const trackRows = [];
  for (const [key, some] of groups) {
    const label = key ? titles.get(key) : 'No track';
    if (!label) return unknownWeek("The plan record has no unambiguous title for a track on this week's plan.");
    const mine = expectedByTrack.get(key) ?? [];
    const done = finished(mine);
    const shown = key ? label : `${label}: its parent is not a track`;
    trackRows.push({
      key,
      label,
      shown,
      mine,
      some,
      cells: [
        shown,
        String(mine.length),
        String(done),
        percent(done, mine.length),
        String(dropped(mine)),
        String(some.length - mine.length),
      ],
      tone: (key ? 'plain' : 'unknown') as Tone,
      share: mine.length ? done / mine.length : 1,
    });
  }
  trackRows.sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || a.share - b.share);
  const left = trackRows.flatMap(({ label, mine }) =>
    mine
      .filter((row) => row.state === 'open')
      .map(({ title, url, milestoned }) => ({
        cells: [label, { text: title, href: url }, milestoned === undefined ? '–' : pacific(milestoned)],
      })),
  );
  const completed = trackRows
    .flatMap(({ label, some }) =>
      some.flatMap(({ state, closed, title, url, added }) =>
        state === 'finished' && closed !== undefined
          ? [{ closed, cells: [{ text: title, href: url }, label, pacific(closed), added ? 'yes' : 'no'] }]
          : [],
      ),
    )
    .sort((a, b) => b.closed - a.closed);
  // Added issues take their track's name from the track table, newest first.
  const late = trackRows
    .flatMap(({ shown, some }) => some.flatMap((row) => (row.added ? [{ row, shown }] : [])))
    .sort((a, b) => b.row.milestoned - a.row.milestoned);
  const result: Week = {
    tile: {
      label: "Week's plan score",
      value: weekScore.value,
      note: `${weekScore.note}; ${ended ? 'ended' : 'ends'} ${due}; ${added.length} added`,
    },
    html: `${heading(`${ended ? 'The last plan, ended' : "This week's plan"}: ${name}`)}<p class="note">${html(`Started ${planTime(starts)}, ${ended ? 'ended' : 'due'} ${due}${ended ? ', and no later plan has started' : ''}. Expected: on the plan when it started. Finished: closed as completed; one closed as not planned stays expected and unfinished. ${weekScore.summary}.`)}</p>${burnUp(plan, expected.length, closes, now)}${table(
      ['Track', 'Expected', 'Finished', 'Score', 'Not planned', 'Added'],
      trackRows,
      '',
    )}${heading('Left this week')}${table(['Track', 'Issue', 'On the plan since'], left, 'Every expected issue is finished.')}${heading('Finished this week')}${table(
      ['Issue', 'Track', 'Finished', 'Added'],
      completed,
      'Nothing is finished yet.',
    )}${heading('Added this week')}<p class="note">${html('Issues put on the plan after it started are counted apart and not in the score.')}</p>${table(
      ['Issue', 'Track', 'Added on', 'State'],
      late.map(({ row, shown }) => ({
        cells: [{ text: row.title, href: row.url }, shown, planTime(row.milestoned), row.state],
      })),
      'Nothing was added after the plan started.',
    )}`,
  };
  const last = previous && scores.get(previous.starts);
  if (previous && last) {
    result.previous = {
      label: "Previous plan's final score",
      value: last.value,
      note: `${previous.name}: ${last.note}`,
    };
  }
  return result;
}

export function issueLedger(found: Read | undefined, now: Date) {
  const ledger = fresh(found?.ledger, now, PLAN_MAX_MS, 'issue ledger', { status: 'string' });
  const plan = fresh(found?.plan, now, PLAN_MAX_MS, 'plan record', { rows: 'list' });
  const ledgerProblem =
    ledger.problem ??
    (ledger.value.status === 'ok'
      ? undefined
      : `The issue ledger says ${text(ledger.value.status)}: ${text(ledger.value.summary)}`);
  return { plan, ledger, ledgerProblem };
}

export function page(found: Read, now: Date): string {
  if (found.problem) return verdict(found.problem, 'unknown');
  // An old or partial record is not used: the plan reads as not known, with the reason shown.
  const { plan, ledgerProblem } = issueLedger(found, now);
  // Each item as it stands once its GitHub blockers are read.
  const rows = list(plan.value.rows).map((row) => (row.table === 'item' ? standing(row) : row));
  const open = tracks(rows, now);
  // Moving is counted directly: an open track with no item in progress is not moving, whether items are left (stalled),
  // all are done (finished but still open), or it has none (empty).
  const moving = open.filter((track) => track.moving);
  const stalled = open.filter((track) => !track.moving && track.done < track.planned);
  const finished = open.filter((track) => !track.moving && track.planned > 0 && track.done === track.planned);
  const empty = open.filter((track) => !track.moving && track.planned === 0);
  const late = open.filter((track) => track.late);
  const planned = open.reduce((sum, track) => sum + track.planned, 0);
  const done = open.reduce((sum, track) => sum + track.done, 0);
  const share = planned ? Math.round((100 * done) / planned) : undefined;
  const items = rows.filter((row) => row.table === 'item');
  const waiting = items.filter((row) => row.state === 'waiting').sort((a, b) => time(a.moved_at) - time(b.moved_at));
  const recent = items
    .filter((row) => row.state === 'done' && now.getTime() - time(row.moved_at) <= WEEK_MS)
    .sort((a, b) => time(b.moved_at) - time(a.moved_at));
  const lastDue = open
    .map((track) => text(track.row.due))
    .filter(Boolean)
    .sort()
    .at(-1);

  // The pace the target needs, beside the pace of the last 7 days, so "100% by the date" reads as reachable or not.
  const daysLeft = lastDue ? Math.ceil((Date.parse(`${lastDue}T23:59:59Z`) - now.getTime()) / 86_400_000) : undefined;
  const needed =
    daysLeft !== undefined && daysLeft > 0 && planned > done ? Math.ceil((planned - done) / daysLeft) : undefined;
  const made = Math.round(recent.length / 7);
  const pace = needed === undefined ? '' : `; needs ${needed} a day, made ${made} a day in the last 7`;

  let said: string;
  let tone: Tone;
  if (plan.problem) {
    said = 'The current plan is not known.';
    tone = 'unknown';
  } else if (open.length === 0) {
    said = 'No track is open in the plan, so there is no current plan to show.';
    tone = 'unknown';
  } else {
    const wrong = [
      stalled.length ? `${stalled.length} stalled` : '',
      finished.length ? `${finished.length} with every item done but still open` : '',
      empty.length ? `${empty.length} with no items` : '',
      late.length ? `${late.length} past due` : '',
    ].filter(Boolean);
    said = `${open.length} open track${open.length === 1 ? '' : 's'}: ${wrong.length ? `${moving.length} moving, ${wrong.join(', ')}` : 'every open track is moving'}; ${done} of ${planned} items done${share === undefined ? '' : ` (${share}%)`}.`;
    tone = worst(wrong.length ? 'bad' : 'good', ledgerProblem ? 'unknown' : 'good');
  }

  const known = plan.problem === undefined;
  const numbers: Tile[] = [
    {
      label: 'Items done',
      value: known ? `${done}/${planned}` : '–',
      note: `${share === undefined ? '–' : `${share}%`}; target 100%${lastDue ? ` by ${lastDue}` : ''}${pace}`,
      // Slower than the target needs means the target date is missed at this pace; compared unrounded.
      ...(known && needed !== undefined
        ? { tone: recent.length / 7 < (planned - done) / (daysLeft ?? 1) ? ('bad' as const) : ('good' as const) }
        : {}),
    },
    {
      label: 'Tracks moving',
      value: known ? `${moving.length}/${open.length}` : '–',
      note: 'target: every open track',
      tone: !known || open.length === 0 ? 'unknown' : moving.length < open.length ? 'bad' : 'good',
    },
    {
      label: 'Tracks past due',
      value: known ? String(late.length) : '–',
      note: 'target 0',
      tone: !known ? 'unknown' : late.length ? 'bad' : 'plain',
    },
    {
      label: 'Items waiting',
      value: known ? String(waiting.length) : '–',
      note: waiting[0] ? `oldest since ${text(waiting[0].moved_at).slice(0, 10)}` : 'target 0',
      tone: !known ? 'unknown' : waiting.length ? 'unknown' : 'plain',
    },
    {
      label: 'Proven done in 7 days',
      value: known ? String(recent.length) : '–',
      note: 'closed with a merged change or a run record',
    },
  ];

  const titleOf = new Map(open.map((track) => [text(track.row.track), named(track.row)]));
  const plan7 = week(found, trackTitles(rows), now);
  numbers.unshift(plan7.tile);
  const wrongRows = [
    ...late.map((track) => ({
      cells: [link(track.row, named(track.row)), `past due ${text(track.row.due)}`, '', ''] as Cell[],
      tone: 'bad' as const,
    })),
    ...[...stalled, ...finished, ...empty].map((track) => ({
      cells: [
        link(track.row, named(track.row)),
        track.planned === 0
          ? 'open with no items'
          : track.done === track.planned
            ? 'every item done, but the track is still open'
            : 'no item in progress',
        '',
        '',
      ] as Cell[],
      tone: 'bad' as const,
    })),
    ...waiting.map((row) => ({
      cells: [link(row, named(row)), blockedBy(row), text(row.owner) || '–', text(row.until) || '–'] as Cell[],
      tone: 'unknown' as const,
    })),
  ];
  const order = (track: Track): number => (track.late ? 0 : track.moving ? 2 : 1);
  // The owner's order first; a track the priorities leave out comes after every ranked one, by due date.
  const rank = (track: Track): number => num(track.row.rank) ?? Number.POSITIVE_INFINITY;
  const trackRows = [...open]
    .sort((a, b) => rank(a) - rank(b) || text(a.row.due).localeCompare(text(b.row.due)))
    .map((track) => {
      const working = track.items.filter((item) => item.state === 'in progress');
      const next = track.items.find((item) => item.state === 'not started');
      return {
        cells: [
          String(num(track.row.rank) ?? '–'),
          link(track.row, named(track.row)),
          text(track.row.due) || '–',
          `${track.done}/${track.planned}`,
          working.length
            ? `${working
                .slice(0, NOW_SHOWN)
                .map((item) => {
                  const review = itemReview(item);
                  return `${named(item)}${review ? ' (in review)' : review === null ? ' (review status not known)' : ''}`;
                })
                .join('; ')}${working.length > NOW_SHOWN ? ` and ${working.length - NOW_SHOWN} more` : ''}`
            : '–',
          next ? named(next) : '–',
        ] as Cell[],
        tone: (order(track) < 2 ? 'bad' : 'good') as Tone,
      };
    });

  return [
    top(said, tone, numbers, {
      problems: [plan.problem, ledgerProblem],
      below: plan7.previous ? [plan7.previous] : [],
    }),
    '<p class="note">The plan: each track (one goal, an issue in the plan repository) with its items done, in progress and next. Tracks are listed in your order of priority (Rank); a track with no rank is not in that order and comes last, by due date. A red row is past due or not moving.</p>',
    plan7.html,
    wrongRows.length ? `${heading('What is wrong')}${table(['What', 'Why', 'Who', 'Until'], wrongRows, '')}` : '',
    `${heading('Tracks')}${table(
      ['Rank', 'Track', 'Due', 'Done', 'Now', 'Next'],
      trackRows,
      known ? 'No track is open.' : 'Not known: the plan record is not current.',
    )}`,
    recent.length
      ? `${heading('Done in the last 7 days')}${table(
          ['Item', 'Track', 'Day'],
          recent.map((row) => ({
            cells: [
              link(row, named(row)),
              titleOf.get(text(row.track)) ?? text(row.track),
              text(row.moved_at).slice(0, 10),
            ],
          })),
          '',
        )}`
      : '',
  ].join('');
}
