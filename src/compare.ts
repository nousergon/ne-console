/**
 * Shipru against Praxis on one pool of real issues split between them by chance, measured the same way for both and
 * shown by day and by week, beside Shipru's count toward taking over. Praxis is the baseline. A temporary page: it is
 * deleted with its menu line once Shipru has taken over. It judges neither tool; a measure a tool does not record reads
 * "not recorded", never a number.
 */
import { type Cell, heading, table, top } from './blocks.ts';
import { html } from './page.ts';
import { PRAXIS_MAX_MS, type Read } from './praxis.ts';
import { clock, fresh, type Json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Each issue's stage changes, one JSON line per issue, written in the same run as Praxis's record. */
export const HISTORY = 'ops/checks/praxis-metrics/history.jsonl';
/** Praxis rewrites its issue history once a sweep day (and after a restart), so a day and a margin is current. */
export const HISTORY_MAX_MS = 26 * 3_600_000;
/** Shipru takes over once it has finished this many issues, pool or not, since the count started. */
export const TARGET = 50;
/** The share of the target that must be mid complexity or higher, the repositories it must span, and its share without help. */
const MID_SHARE = 1 / 3;
const REPOS = 3;
const ALONE_SHARE = 0.9;
/** The pace that dates the target is the finished issues of this many most recent days. */
const PACE_DAYS = 3;
const DAY_MS = 86_400_000;

/** Praxis's stages, by the Shipru step they match; time in a stage runs until the issue's next stage change. */
const PRAXIS_STEPS: [string, string[]][] = [
  ['waiting', ['ready']],
  ['writing', ['claimed']],
  ['reviewing', ['drafted']],
  ['merging', ['reviewed', 'pending_merge']],
];
/** Shipru's steps, each recorded as `<step>_minutes` on an issue row. */
const STEPS = ['waiting', 'writing', 'checking', 'reviewing', 'merging'];
/** Whose a Praxis failure is, by its reason code: our code or a service, the model's draft, or the issue itself. */
const WHOSE: [string, Set<string>][] = [
  [
    'ours',
    new Set([
      'setup_failed',
      'gate_could_not_run',
      'agent_job_failed',
      'token_limit',
      'reconcile',
      'spend_line_stopped',
      'review_unavailable',
      'credential_mint_failed',
      'merge_conflicted',
      'merge_unknown',
      'merge_closed',
      'merge_ejected',
    ]),
  ],
  [
    'the model',
    new Set(['draft_failed', 'checks_red', 'review_findings', 'review_rounds_exhausted', 'untouched_files']),
  ],
  [
    'the issue',
    new Set([
      'spec_blocked',
      'issue_unclear',
      'issue_not_ready',
      'issue_file_missing_at_base',
      'issue_foreign_repository',
      'found_done_refused',
      'done_unproven',
    ]),
  ],
];
/** Who a failure's cause names, in Shipru's `failures` text: our code or a service, the model's draft, the issue. */
const CAUSES: [string, string][] = [
  ['ours', 'ours'],
  ['draft', 'the model'],
  ['issue', 'the issue'],
];

export type Lines = { rows: Json[]; written?: Date; bad: number; problem?: string };

/** A JSON-lines file and when it was written; a line that is not JSON, or lacks `needs`, is counted, never skipped. */
async function lines(s3: S3 | undefined, key: string, what: string, needs: (row: Json) => boolean): Promise<Lines> {
  if (s3 === undefined) return { rows: [], bad: 0, problem: 'No records bucket is set.' };
  try {
    const [listed, body] = await Promise.all([s3.list(key), s3.get(key)]);
    const rows: Json[] = [];
    let bad = 0;
    for (const line of body.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = object(JSON.parse(line));
        if (needs(row)) rows.push(row);
        else bad += 1;
      } catch {
        bad += 1;
      }
    }
    const written = listed.find((one) => one.key === key)?.modified;
    return written ? { rows, written, bad } : { rows, bad, problem: `${what} does not say when it was written.` };
  } catch {
    return { rows: [], bad: 0, problem: `${what} could not be read.` };
  }
}

/** Praxis's issue history: each row needs its list of stage changes. */
export const history = (s3: S3 | undefined): Promise<Lines> =>
  lines(s3, HISTORY, "Praxis's issue history", (row) => Array.isArray(row.history));
/** The middle value, or the mean of the two middle values; undefined for none. */
const median = (values: number[]): number | undefined => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};
const share = (part: number, whole: number): string => (whole ? `${Math.round((100 * part) / whole)}%` : '–');
const at = (value: unknown): number => Date.parse(text(value));

/**
 * The repository an item's work lands in: "owner/repo#N" names it, and "owner/tracker#N:owner/repo" (an issue filed in a
 * tracker for another repository) names it after the colon. The whole item when it names neither.
 */
const repoOf = (item: string): string =>
  /^[\w.-]+\/[\w.-]+#\d+:(?:[\w.-]+\/)?([\w.-]+)$/.exec(item)?.[1] ??
  /^(?:[\w.-]+\/)?([\w.-]+)#\d+$/.exec(item)?.[1] ??
  item;
/** "owner/repo#N" or "repo#N" (Praxis leaves out its owner) as the issue's address, or no link. */
const issue = (item: string): Cell => {
  const found = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)(?::[\w./-]+)?$/.exec(item);
  return found
    ? { text: item, href: `https://github.com/${found[1] ?? 'nousergon'}/${found[2]}/issues/${found[3]}` }
    : item;
};

/** A Shipru row that failed: it stopped, or was taken away after a draft. A withdrawal before any draft counts nowhere. */
const shipruFailed = (row: Json): boolean =>
  text(row.stage) === 'stopped' || (text(row.stage) === 'withdrawn' && (num(row.drafts) ?? 0) > 0);

/** How one pool issue ended for the tool that drew it. */
export type Result = {
  tool: 'Shipru' | 'Praxis';
  item: string;
  complexity: string;
  /** When the tool took it: Shipru's first `taken`, Praxis's first claim; both follow the draw within minutes. */
  drawn: number;
  how: 'finished' | 'failed' | 'already done' | 'open';
  alone: boolean;
  end?: number;
  /** Dollars spent on a finished issue; undefined when the tool does not record it. */
  cost?: number;
  /** Minutes in each step, for an issue that has ended. */
  steps?: Record<string, number>;
  /** Whose each failure was, one word per failure. */
  whose: string[];
};

/**
 * Shipru's result for one pool issue, from all its rows for it. One issue counts once: an earlier failure stays a
 * failure even when a later try lands. Without help is the row's `unaided`; in agens a person merges, so there a landing
 * with no failure before it is without help.
 */
function shipruResult(rows: Json[], draw: Json): Result {
  const failed = rows.filter(shipruFailed).sort((a, b) => at(a.ended) - at(b.ended))[0];
  const landed = rows.find((row) => text(row.stage) === 'landed' && text(row.ended));
  const done = rows.find((row) => text(row.stage) === 'already_done' && text(row.ended));
  const ending = failed ?? landed ?? done;
  const how = failed ? 'failed' : landed ? 'finished' : done ? 'already done' : 'open';
  const repo = repoOf(text(landed?.item));
  const steps = ending
    ? Object.fromEntries(STEPS.map((step) => [step, num(ending[`${step}_minutes`]) ?? Number.NaN]))
    : undefined;
  const whose = rows
    .filter((row) => text(row.failures))
    .flatMap((row) =>
      CAUSES.filter(([word]) => new RegExp(`\\b${word}\\b`).test(text(row.failures))).map(([, n]) => n),
    );
  return {
    tool: 'Shipru',
    item: text((ending ?? rows[0])?.item),
    complexity: text(draw.complexity) || 'not recorded',
    drawn: at(draw.drawn),
    how,
    alone: how === 'finished' && (landed?.unaided === true || repo === 'agens'),
    ...(ending ? { end: at(ending.ended) } : {}),
    ...(how === 'finished' && rows.every((row) => num(row.usd) !== undefined)
      ? { cost: rows.reduce((sum, row) => sum + (num(row.usd) ?? 0), 0) }
      : {}),
    ...(steps && Object.values(steps).every((value) => !Number.isNaN(value)) ? { steps } : {}),
    whose,
  };
}

/**
 * Praxis's result for one pool issue, from its stage history. Finished = landed; failed = given back (refiled) or
 * taken away after a draft (withdrawn after `drafted`). A `needs_fix` is Praxis trying again, not an ending. Praxis
 * records no help, so a landing counts as without help, and it records no cost per issue. found_done = already done.
 */
function praxisResult(row: Json | undefined, draw: Json, tracker: string): Result {
  const moves = list(row?.history)
    .map((move) => ({ stage: text(move.stage), at: at(move.at), reason: text(move.reason_code) }))
    .filter((move) => move.stage && !Number.isNaN(move.at))
    .sort((x, y) => x.at - y.at);
  const drafted = (index: number): boolean => moves.slice(0, index).some((move) => move.stage === 'drafted');
  const failIndex = moves.findIndex(
    (move, index) => move.stage === 'refiled' || (move.stage === 'withdrawn' && drafted(index)),
  );
  const landIndex = moves.findIndex((move) => move.stage === 'landed');
  // Praxis closes an issue whose acceptance already holds as found_done: already done, neither finished nor failed.
  const doneIndex = moves.findIndex((move) => move.stage === 'found_done');
  const endIndex = failIndex >= 0 ? failIndex : landIndex >= 0 ? landIndex : doneIndex;
  const how = failIndex >= 0 ? 'failed' : landIndex >= 0 ? 'finished' : doneIndex >= 0 ? 'already done' : 'open';
  let steps: Record<string, number> | undefined;
  if (endIndex >= 0) {
    steps = Object.fromEntries(PRAXIS_STEPS.map(([step]) => [step, 0]));
    moves.slice(0, endIndex).forEach((move, index) => {
      const step = PRAXIS_STEPS.find(([, stages]) => stages.includes(move.stage))?.[0];
      const next = moves[index + 1];
      if (step && next && steps) steps[step] = (steps[step] ?? 0) + Math.round((next.at - move.at) / 60_000);
    });
  }
  const whose = moves
    .filter((move) => move.stage === 'needs_fix')
    .map((move) => WHOSE.find(([, codes]) => codes.has(move.reason))?.[0] ?? 'not sorted');
  return {
    tool: 'Praxis',
    item: `${tracker}#${num(draw.issue)}`,
    complexity: text(draw.complexity) || 'not recorded',
    drawn: at(draw.drawn),
    how,
    alone: how === 'finished',
    ...(endIndex >= 0 && moves[endIndex] ? { end: moves[endIndex].at } : {}),
    ...(steps ? { steps } : {}),
    whose,
  };
}

/**
 * Operator settings, since the tracker is private: the tracker repository pool issues are filed in, where the split
 * starts, and which tracker issues Praxis already held before the first draw.
 */
export type Split = { tracker?: string; start?: number; exclude: Set<number> };

/**
 * Each pool issue's result for the tool that drew it. Shipru marks its drawn issues `pool` on its own rows. Praxis gets
 * only drawn issues from the split's start, so its half is every tracker issue it first claimed after the start, less
 * those it held before the first draw.
 */
export function pool(shipruRows: Json[], praxisHistory: Json[], split: Split): Result[] {
  const ours = shipruRows.filter((row) => row.table === 'issue' && row.pool === true);
  const numbers = [...new Set(ours.map((row) => text(row.item)))];
  const shipru = numbers.map((item) => {
    const rows = ours.filter((row) => text(row.item) === item);
    const first = [...rows].sort((a, b) => at(a.taken) - at(b.taken))[0] ?? {};
    return shipruResult(rows, { complexity: first.complexity, drawn: first.taken });
  });
  const praxis = praxisHistory
    .filter((row) => text(row.repo) === split.tracker && !split.exclude.has(num(row.issue) ?? -1))
    .map((row) => {
      const claimed = list(row.history)
        .filter((move) => text(move.stage) === 'claimed')
        .map((move) => at(move.at))
        .filter((moment) => !Number.isNaN(moment))
        .sort((a, b) => a - b)[0];
      return { row, claimed };
    })
    .filter(({ claimed }) => split.start !== undefined && claimed !== undefined && claimed > split.start)
    .map(({ row, claimed }) =>
      praxisResult(row, { issue: row.issue, drawn: new Date(claimed ?? 0).toISOString() }, split.tracker ?? ''),
    );
  return [...shipru, ...praxis];
}

/** The Monday (UTC) that starts a moment's week. */
const weekOf = (moment: number): string => {
  const day = new Date(moment);
  return new Date(moment - ((day.getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
};

/** One row per period and tool: counts, the share finished without help, middle minutes from taken to merge, cost each. */
export function periods(results: Result[], key: (moment: number) => string): { cells: Cell[] }[] {
  const ended = results.filter((one) => one.end !== undefined);
  const keys = [...new Set(ended.map((one) => key(one.end ?? 0)))].sort().reverse();
  return keys.flatMap((period) =>
    (['Shipru', 'Praxis'] as const).map((tool) => {
      const mine = ended.filter((one) => one.tool === tool && key(one.end ?? 0) === period);
      const finished = mine.filter((one) => one.how === 'finished');
      const failed = mine.filter((one) => one.how === 'failed').length;
      const alone = finished.filter((one) => one.alone).length;
      const minutes = median(finished.map((one) => ((one.end ?? 0) - one.drawn) / 60_000));
      const costs = finished.map((one) => one.cost);
      const cost =
        !finished.length || costs.some((one) => one === undefined)
          ? tool === 'Praxis'
            ? 'not recorded'
            : '–'
          : `$${(costs.reduce((sum: number, one) => sum + (one ?? 0), 0) / finished.length).toFixed(2)}`;
      return {
        cells: [
          period,
          tool,
          String(finished.length),
          String(failed),
          String(mine.filter((one) => one.how === 'already done').length),
          `${share(alone, finished.length + failed)} (${alone} of ${finished.length + failed})`,
          minutes === undefined ? '–' : String(minutes),
          cost,
        ],
      };
    }),
  );
}

/** A tool's middle minutes in each step and its failures by whose, over its ended pool issues. */
function overall(results: Result[], tool: 'Shipru' | 'Praxis'): { steps: string; failures: string } {
  // Only ended issues: an open one's failed try may still be followed by a landing, so it is not counted yet.
  const mine = results.filter((one) => one.tool === tool && one.end !== undefined);
  const timed = mine.filter((one) => one.steps);
  const names = tool === 'Shipru' ? STEPS : PRAXIS_STEPS.map(([step]) => step);
  const steps = timed.length
    ? `${names.map((step) => `${step} ${median(timed.map((one) => one.steps?.[step] ?? 0))}`).join(', ')} min, over ${timed.length} issues${tool === 'Praxis' ? '; checks not recorded' : ''}`
    : 'no pool issue has ended';
  const counted = new Map<string, number>();
  for (const word of mine.flatMap((one) => one.whose)) counted.set(word, (counted.get(word) ?? 0) + 1);
  const total = [...counted.values()].reduce((sum, n) => sum + n, 0);
  const unit = tool === 'Shipru' ? 'issues naming' : 'failed tries';
  return {
    steps,
    failures: total ? `${[...counted].map(([word, n]) => `${word} ${n}`).join(', ')} (${unit})` : 'none',
  };
}

/**
 * Shipru's count toward taking over: issues it landed since `start`, pool or not, with the conditions beside it, and
 * the day it reaches TARGET at the pace of the last PACE_DAYS days. Before the count has run that long the pace is over
 * the days it has run, never less than one, so a first hour's issue is not read as a day's.
 */
export function takeover(
  rows: Json[],
  now: Date,
  start: number | undefined,
): { finished: number; reach: string; pace: number; said: string; conditions: { cells: Cell[] }[] } {
  const since = start ?? 0;
  const ended = rows.filter((row) => row.table === 'issue' && at(row.ended) >= since);
  const landed = ended.filter((row) => text(row.stage) === 'landed');
  const failed = ended.filter(shipruFailed).length;
  const alone = landed.filter((row) => row.unaided === true || repoOf(text(row.item)) === 'agens').length;
  const recent = landed.filter((row) => now.getTime() - at(row.ended) <= PACE_DAYS * DAY_MS).length;
  const ran = start === undefined ? PACE_DAYS : (now.getTime() - start) / DAY_MS;
  const pace = recent / Math.min(PACE_DAYS, Math.max(1, ran));
  const left = Math.max(TARGET - landed.length, 0);
  const reach =
    left === 0
      ? 'reached'
      : pace > 0
        ? new Date(now.getTime() + Math.ceil(left / pace) * DAY_MS).toISOString().slice(0, 10)
        : 'not at this pace';
  const told = landed.filter((row) => text(row.complexity));
  const mid = told.filter((row) => ['mid', 'high'].includes(text(row.complexity))).length;
  const repos = new Set(landed.map((row) => repoOf(text(row.item)))).size;
  const conditions = [
    { cells: ['Issues finished, pool or not', `${landed.length}`, `${TARGET}`] },
    {
      cells: [
        'Mid complexity or higher',
        told.length === landed.length && landed.length
          ? `${share(mid, landed.length)} (${mid} of ${landed.length})`
          : 'not recorded',
        `at least ${Math.round(100 * MID_SHARE)}%`,
      ],
    },
    { cells: ['Repositories', String(repos), `at least ${REPOS}`] },
    {
      cells: [
        'Finished without help, of finished and failed',
        `${share(alone, landed.length + failed)} (${alone} of ${landed.length + failed})`,
        `at least ${Math.round(100 * ALONE_SHARE)}%`,
      ],
    },
    { cells: ['Broken: main red after a merge, a revert, a later repair', 'not recorded', 'none'] },
  ];
  const said = `Shipru has finished ${landed.length} of the ${TARGET} issues it needs to take over; ${left === 0 ? 'that count is reached' : pace > 0 ? `at ${pace.toFixed(1)} a day it gets there on ${reach}` : 'none landed in the last 3 days'}`;
  return { finished: landed.length, reach, pace, said, conditions };
}

/**
 * `links` are operator settings, since both live in a private tracker: where the test's owner records his agreement and
 * verdict, the checklist of what Praxis does and whether Shipru has it, and when Shipru's count toward taking over starts.
 */
export function page(
  found: Read,
  links: { signoff?: string | undefined; checklist?: string | undefined; start?: string | undefined },
  now: Date,
  past: Lines = { rows: [], bad: 0, problem: "Praxis's issue history was not read." },
  split: Split = { exclude: new Set() },
): string {
  const parsed = Date.parse(links.start ?? '');
  const start = Number.isNaN(parsed) ? undefined : parsed;
  const s = fresh(found.shipru, now, PRAXIS_MAX_MS, 'Shipru record', { rows: 'list' });
  const historyProblem =
    past.problem ??
    (!past.written || now.getTime() - past.written.getTime() > HISTORY_MAX_MS
      ? `Praxis's issue history is out of date: it was written ${past.written ? clock(past.written) : 'at an unknown time'}.`
      : past.bad
        ? `Praxis's issue history has ${past.bad} lines this page cannot read.`
        : undefined);
  const splitProblem =
    split.start === undefined || !split.tracker
      ? 'Where the pool split starts, or its tracker, is not set.'
      : undefined;
  const ahead = s.problem ? undefined : takeover(list(s.value.rows), now, start);
  const results = s.problem || historyProblem || splitProblem ? undefined : pool(list(s.value.rows), past.rows, split);
  const side = (tool: 'Shipru' | 'Praxis'): { finished: number; failed: number; alone: number } => {
    const mine = (results ?? []).filter((one) => one.tool === tool);
    const finished = mine.filter((one) => one.how === 'finished');
    return {
      finished: finished.length,
      failed: mine.filter((one) => one.how === 'failed').length,
      alone: finished.filter((one) => one.alone).length,
    };
  };
  const a = side('Shipru');
  const b = side('Praxis');
  const ofPool = (one: { finished: number; failed: number; alone: number }): string =>
    one.finished + one.failed
      ? `${share(one.alone, one.finished + one.failed)} without help (${one.alone} of ${one.finished + one.failed})`
      : 'none ended yet';
  const said = `${ahead ? ahead.said : "Shipru's count toward taking over is not known"}. In the pool: ${results ? `Shipru ${ofPool(a)}, Praxis ${ofPool(b)}` : 'not known'}.`;
  const numbers = [
    {
      label: `Shipru: finished of ${TARGET}`,
      value: ahead ? `${ahead.finished} of ${TARGET}` : '–',
      note: ahead ? `${ahead.pace.toFixed(1)} a day lately` : '',
    },
    {
      label: `Shipru: reaches ${TARGET}`,
      value: ahead ? ahead.reach : '–',
      note: `at the last ${PACE_DAYS} days' pace`,
    },
    {
      label: 'Pool: Shipru without help',
      value: results ? share(a.alone, a.finished + a.failed) : '–',
      note: results ? `${a.alone} of ${a.finished + a.failed}` : '',
    },
    {
      label: 'Pool: Praxis without help',
      value: results ? share(b.alone, b.finished + b.failed) : '–',
      note: results ? `${b.alone} of ${b.finished + b.failed}` : '',
    },
  ];
  const heads = [
    'Tool',
    'Finished',
    'Failed',
    'Already done',
    'Without help',
    'Minutes from taken to merge, middle',
    'Cost per finished',
  ];
  // With the pool not known, an empty table would read as "nothing happened"; it says not known instead.
  const unknownPool = 'Not known: see the reason above.';
  const s1 = results ? overall(results, 'Shipru') : undefined;
  const p1 = results ? overall(results, 'Praxis') : undefined;
  const measures = table(
    ['Measure', 'Shipru', 'Praxis'],
    [
      { cells: ['Minutes in each step, middle per issue', s1?.steps ?? 'not known', p1?.steps ?? 'not known'] },
      { cells: ['Failures, and whose', s1?.failures ?? 'not known', p1?.failures ?? 'not known'] },
      {
        cells: [
          'Breakages: main red after a merge, a revert, a merge that should have waited',
          'not recorded',
          'not recorded',
        ],
      },
    ],
    'No measure.',
  );
  const issues = table(
    ['Tool', 'Issue', 'Complexity', 'How it ended', 'Taken'],
    [...(results ?? [])]
      .sort((x, y) => y.drawn - x.drawn)
      .map((one) => ({
        cells: [
          one.tool,
          issue(one.item),
          one.complexity,
          `${one.how}${one.alone ? ', without help' : ''}`,
          Number.isNaN(one.drawn) ? '–' : clock(new Date(one.drawn)),
        ],
      })),
    results ? 'No issue has been drawn.' : unknownPool,
  );
  const link = (url: string | undefined, words: string): string =>
    url && /^https:\/\//.test(url)
      ? `<p>${html(words)}: <a href="${html(url)}">open it</a>.</p>`
      : `<p>${html(words)}: where it is kept is not set.</p>`;
  const sign = `${link(links.signoff, "The test owner's agreement and verdict")}${link(links.checklist, 'What Praxis does and whether Shipru has it, line by line')}`;
  return [
    top(said, 'plain', numbers, { problems: [found.problem, s.problem, historyProblem, splitProblem] }),
    '<p class="note">Shipru against Praxis on one pool of issues split at random between them, by day and by week, and Shipru\'s count toward the 50 finished issues after which it takes over.</p>',
    sign,
    heading(`Toward taking over: Shipru's issues since the count started, pool or not`),
    table(['Condition', 'Now', 'Needs'], ahead?.conditions ?? [], "Shipru's record could not be read."),
    heading('The pool by week (week starting Monday, UTC)'),
    table(
      ['Week', ...heads],
      results ? periods(results, weekOf) : [],
      results ? 'No pool issue has ended.' : unknownPool,
    ),
    heading('The pool by day (UTC, the day an issue ended)'),
    table(
      ['Day', ...heads],
      results ? periods(results, (moment) => new Date(moment).toISOString().slice(0, 10)) : [],
      results ? 'No pool issue has ended.' : unknownPool,
    ),
    heading('Steps and failures, over all ended pool issues'),
    measures,
    heading('Pool issues, newest first'),
    issues,
  ].join('');
}
