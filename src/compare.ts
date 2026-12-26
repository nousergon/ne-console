/**
 * Shipru beside Praxis for the week they run side by side: how each job ends, measured the same way for both, and the
 * list of issues each took. A temporary page: it is deleted with its menu line once the comparison is decided. It
 * judges neither tool; a measure a tool does not record reads "not recorded", never a number.
 */
import { type Cell, heading, table, top } from './blocks.ts';
import { html } from './page.ts';
import { PRAXIS_MAX_MS, type Read } from './praxis.ts';
import { clock, fresh, type Json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Praxis outcomes that end a run, and those that do not yet; any other is counted as not known. */
const PRAXIS_ENDS = new Set([
  'landed',
  'needs_fix',
  'failed',
  'refused',
  'abandoned',
  'found_done',
  'refiled',
  'setup_hold',
  'lease_lost',
  'released',
]);
const PRAXIS_OPEN = new Set(['pending_merge', 'running', 'claimed', '']);
/** Praxis's record holds only its newest runs. */
const PRAXIS_KEPT = 60;

/** Each issue's stage changes, one JSON line per issue, written in the same run as Praxis's record. */
export const HISTORY = 'ops/checks/praxis-metrics/history.jsonl';
/** Praxis's steps and failures are counted over the issues it moved in this window. */
const WINDOW_MS = 7 * 86_400_000;
/** Praxis rewrites its issue history once a sweep day (and after a restart), so a day and a margin is current. */
export const HISTORY_MAX_MS = 26 * 3_600_000;
/** Praxis's stages, by the Shipru step they match; time in a stage runs until the issue's next stage change. */
const PRAXIS_STEPS: [string, string[]][] = [
  ['waiting', ['ready']],
  ['writing', ['claimed']],
  ['reviewing', ['drafted']],
  ['merging', ['reviewed', 'pending_merge']],
];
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

export type History = { rows: Json[]; written?: Date; bad: number; problem?: string };

/** Praxis's issue history and when it was written; a line that is not JSON is counted, never skipped silently. */
export async function history(s3: S3 | undefined): Promise<History> {
  if (s3 === undefined) return { rows: [], bad: 0, problem: 'No records bucket is set.' };
  try {
    const [listed, body] = await Promise.all([s3.list(HISTORY), s3.get(HISTORY)]);
    const rows: Json[] = [];
    let bad = 0;
    for (const line of body.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = object(JSON.parse(line));
        // A line without a history list says nothing this page can count, so it is counted as bad, not skipped.
        if (Array.isArray(row.history)) rows.push(row);
        else bad += 1;
      } catch {
        bad += 1;
      }
    }
    const written = listed.find((one) => one.key === HISTORY)?.modified;
    return written
      ? { rows, written, bad }
      : { rows, bad, problem: "Praxis's issue history does not say when it was written." };
  } catch {
    return { rows: [], bad: 0, problem: "Praxis's issue history could not be read." };
  }
}

/** The middle value, or the mean of the two middle values; undefined for none. */
const median = (values: number[]): number | undefined => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
};

/**
 * Praxis's median minutes per issue in each step and its failures by whose, over the last week. The two tools end
 * different numbers of issues, so a total would compare counts, not speed. Minutes come only from issues
 * whose whole history lies in the week and that are in no step now, so every step they entered has its end: an issue
 * still in a step, or begun before the week, would add only part of its time and read as quicker. Not known
 * when the history is missing, old, or holds a line this page cannot read.
 */
export function praxisSteps(
  found: History,
  now: Date,
  start?: number,
): { steps?: string; failures?: string; problem?: string } {
  if (found.problem) return { problem: found.problem };
  if (!found.written || now.getTime() - found.written.getTime() > HISTORY_MAX_MS)
    return {
      problem: `Praxis's issue history is out of date: it was written ${found.written ? clock(found.written) : 'at an unknown time'}.`,
    };
  if (found.bad) return { problem: `Praxis's issue history has ${found.bad} lines that are not JSON.` };
  // The trial week counts from its own start, never from before it.
  const since = Math.max(now.getTime() - WINDOW_MS, start ?? 0);
  const minutes = new Map<string, number[]>();
  const failed = new Map<string, number>();
  let whole = 0;
  let partial = 0;
  let unsorted = 0;
  let failures = 0;
  for (const row of found.rows) {
    const moves = list(row.history)
      .filter((move) => text(move.stage))
      .map((move) => ({ stage: text(move.stage), at: Date.parse(text(move.at)), reason: text(move.reason_code) }))
      .filter((move) => !Number.isNaN(move.at))
      .sort((x, y) => x.at - y.at);
    const timed = (stage: string): string | undefined => PRAXIS_STEPS.find(([, stages]) => stages.includes(stage))?.[0];
    const first = moves[0];
    const last = moves.at(-1);
    if (first && last && last.at >= since) {
      if (first.at >= since && timed(last.stage) === undefined) {
        whole += 1;
        const mine = new Map<string, number>();
        moves.forEach((move, index) => {
          const step = timed(move.stage);
          const next = moves[index + 1];
          if (step && next) mine.set(step, (mine.get(step) ?? 0) + (next.at - move.at) / 60_000);
        });
        for (const [step] of PRAXIS_STEPS) minutes.set(step, [...(minutes.get(step) ?? []), mine.get(step) ?? 0]);
      } else partial += 1;
    }
    for (const move of moves) {
      if (move.at < since || move.stage !== 'needs_fix') continue;
      failures += 1;
      const whose = WHOSE.find(([, codes]) => codes.has(move.reason))?.[0];
      if (whose) failed.set(whose, (failed.get(whose) ?? 0) + 1);
      else unsorted += 1;
    }
  }
  const left = partial ? `; ${partial} still in a step or begun earlier are left out` : '';
  const steps = whole
    ? `median per issue: ${PRAXIS_STEPS.map(([step]) => `${step} ${median(minutes.get(step) ?? []) ?? 0}`).join(', ')} min, over ${whole} issues begun and out of every step within 7 days${left}`
    : `no issue began and left every step within 7 days${left}`;
  const named = WHOSE.map(([whose]) => `${whose} ${failed.get(whose) ?? 0}`).join(', ');
  return {
    steps,
    failures: `${failures} failures${failures ? `; naming ${named}${unsorted ? `, not sorted ${unsorted}` : ''}` : ''}`,
  };
}

const share = (part: number, whole: number): string => (whole ? `${Math.round((100 * part) / whole)}%` : '–');
/** "owner/repo#N" or "repo#N" (Praxis leaves out its owner) as the issue's address, or no link. */
const issue = (item: string): Cell => {
  const found = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/.exec(item);
  return found
    ? { text: item, href: `https://github.com/${found[1] ?? 'nousergon'}/${found[2]}/issues/${found[3]}` }
    : item;
};

type Side = {
  ended: number;
  alone: number;
  strange: number;
  rows: { tool: string; item: string; how: string; at: string; pull?: string }[];
};
/** Shipru's steps, each recorded as `<step>_minutes` on an issue row. */
const STEPS = ['waiting', 'writing', 'checking', 'reviewing', 'merging'];
/** Who a failure's cause names, in Shipru's `failures` text: our code or a service, the model's draft, the issue. */
const CAUSES: [string, string][] = [
  ['ours', 'ours'],
  ['draft', 'the model'],
  ['issue', 'the issue'],
];

function shipru(found: Json): Side & {
  drafts: number | undefined;
  tries: number | undefined;
  faults: number | undefined;
  steps: string | undefined;
  failures: string | undefined;
} {
  const all = list(found.rows).filter((row) => row.table === 'issue');
  // Withdrawn issues were taken back by a person, so they are neither a success nor a failure.
  const ended = all.filter((row) => text(row.ended) && text(row.stage) !== 'withdrawn');
  const sum = (key: string, rows = all): number | undefined =>
    rows.length && rows.every((row) => num(row[key]) !== undefined)
      ? rows.reduce((total, row) => total + (num(row[key]) ?? 0), 0)
      : undefined;
  // A median per issue, so the two tools compare speed and not how many issues each ended; only where every ended
  // issue records the step, since a median of some would leave out the rest.
  const middle = (key: string): number | undefined =>
    ended.every((row) => num(row[key]) !== undefined) ? median(ended.map((row) => num(row[key]) ?? 0)) : undefined;
  const minutes = STEPS.map((step) => [step, middle(`${step}_minutes`)] as const);
  const model = middle('model_minutes');
  const steps = minutes.every(([, value]) => value !== undefined)
    ? `median per issue: ${minutes.map(([step, value]) => `${step} ${value}`).join(', ')} min, over ${ended.length} issues; the models' part, median ${model ?? '–'}`
    : undefined;
  // `failures` is text on every row once recorded; absent on any ended row, the count is not known.
  const told = ended.length > 0 && ended.every((row) => typeof row.failures === 'string');
  const failed = ended.filter((row) => text(row.failures));
  const failures = told
    ? `${failed.length} of ${ended.length} issues had one${failed.length ? `; naming ${CAUSES.map(([word, name]) => `${name} ${failed.filter((row) => new RegExp(`\\b${word}\\b`).test(text(row.failures))).length}`).join(', ')}` : ''}`
    : undefined;
  return {
    ended: ended.length,
    alone: ended.filter((row) => row.unaided === true || text(row.stage) === 'already_done').length,
    strange: 0,
    drafts: sum('drafts'),
    tries: sum('tries'),
    faults: sum('our_faults'),
    steps,
    failures,
    rows: all.map((row) => ({
      tool: 'Shipru',
      item: text(row.item),
      how: text(row.ended)
        ? `${text(row.stage) || 'ended'}${row.unaided === true ? ', without help' : ''}`
        : `${text(row.stage) || 'open'} (not ended)`,
      ...(text(row.failures) ? { how: `${text(row.stage) || 'ended'}: ${text(row.failures)}` } : {}),
      at: text(row.taken),
      pull: text(row.pull),
    })),
  };
}

function praxis(found: Json): Side {
  const runs = list(found.rows).filter((row) => row.table === 'run');
  const ended = runs.filter((row) => PRAXIS_ENDS.has(text(row.outcome)));
  return {
    ended: ended.length,
    alone: ended.filter((row) => text(row.outcome) === 'landed').length,
    strange: runs.filter((row) => !PRAXIS_ENDS.has(text(row.outcome)) && !PRAXIS_OPEN.has(text(row.outcome))).length,
    rows: runs.map((row) => ({
      tool: 'Praxis',
      item: text(row.item),
      how: `${text(row.outcome) || 'running'}${text(row.reason) ? `: ${text(row.reason)}` : ''}`,
      at: text(row.started_at),
    })),
  };
}

/**
 * `links` are operator settings, since both live in a private tracker: where the test's owner records his agreement and
 * verdict, and the checklist of what Praxis does and whether Shipru has it. The page links to them and copies nothing.
 */
export function page(
  found: Read,
  links: { signoff?: string | undefined; checklist?: string | undefined; start?: string | undefined },
  now: Date,
  past: History = { rows: [], bad: 0, problem: "Praxis's issue history was not read." },
): string {
  // The side-by-side week starts at an operator-set moment; work begun or ended before it belongs to neither tool's week.
  const parsed = Date.parse(links.start ?? '');
  const start = Number.isNaN(parsed) ? undefined : parsed;
  const inWeek = (rows: Json[], fields: string[]): Json[] =>
    start === undefined ? rows : rows.filter((row) => fields.some((field) => Date.parse(text(row[field])) >= start));
  const told = praxisSteps(past, now, start);
  const p = fresh(found.praxis, now, PRAXIS_MAX_MS, 'Praxis record', { rows: 'list' });
  const s = fresh(found.shipru, now, PRAXIS_MAX_MS, 'Shipru record', { rows: 'list' });
  const a = s.problem ? undefined : shipru({ rows: inWeek(list(s.value.rows), ['taken', 'ended']) });
  const b = p.problem ? undefined : praxis({ rows: inWeek(list(p.value.rows), ['started_at']) });
  const since = start === undefined ? '' : ` since ${new Date(start).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const ofTool = (side: Side | undefined, word: string): string =>
    side === undefined ? 'not known' : `${share(side.alone, side.ended)} ${word} (${side.alone} of ${side.ended})`;
  const said = `Shipru${since}: ${a ? `${a.ended} issues ended, ${ofTool(a, 'without help')}` : 'not known'}. Praxis: ${b ? `${b.ended} runs ended, ${ofTool(b, 'landed')} in its newest ${PRAXIS_KEPT} runs` : 'not known'}.`;
  const numbers = [
    { label: 'Shipru: issues ended', value: a ? String(a.ended) : '–' },
    {
      label: 'Shipru: finished without help',
      value: a ? share(a.alone, a.ended) : '–',
      note: a ? `${a.alone} of ${a.ended}` : '',
    },
    { label: 'Praxis: runs ended', value: b ? String(b.ended) : '–', note: `its newest ${PRAXIS_KEPT} runs only` },
    { label: 'Praxis: landed', value: b ? share(b.alone, b.ended) : '–', note: b ? `${b.alone} of ${b.ended}` : '' },
  ];
  const missingNote = 'not recorded yet';
  const measures = table(
    ['Measure', 'Shipru', 'Praxis'],
    [
      { cells: ['Ended, and the share finished without help', ofTool(a, 'without help'), ofTool(b, 'landed')] },
      {
        cells: [
          "Minutes in each step, median per issue, and the models' part",
          a?.steps ?? missingNote,
          told.steps ?? 'not known',
        ],
      },
      { cells: ['Failures, and whose', a?.failures ?? missingNote, told.failures ?? 'not known'] },
      {
        cells: [
          'Drafts, tries and our own faults',
          a?.drafts === undefined
            ? missingNote
            : `${a.drafts} drafts, ${a.tries ?? '–'} tries, ${a.faults ?? '–'} faults`,
          missingNote,
        ],
      },
      {
        cells: [
          'Breakages: main red after a merge, a revert, a merge that should have waited',
          missingNote,
          missingNote,
        ],
      },
      ...(b?.strange ? [{ cells: ['Praxis outcomes this page does not know', '–', String(b.strange)] as Cell[] }] : []),
    ],
    'No measure.',
  );
  const issues = table(
    ['Tool', 'Issue', 'How it ended', 'Pull request', 'Started'],
    [...(a?.rows ?? []), ...(b?.rows ?? [])]
      .sort((x, y) => y.at.localeCompare(x.at))
      .map((row) => ({
        cells: [
          row.tool,
          issue(row.item),
          row.how,
          row.pull ? { text: 'pull request', href: row.pull } : '–',
          row.at ? clock(new Date(row.at)) : '–',
        ],
      })),
    'Neither record lists an issue.',
  );
  const link = (url: string | undefined, words: string): string =>
    url && /^https:\/\//.test(url)
      ? `<p>${html(words)}: <a href="${html(url)}">open it</a>.</p>`
      : `<p>${html(words)}: where it is kept is not set.</p>`;
  const sign = `${link(links.signoff, "The test owner's agreement and verdict")}${link(links.checklist, 'What Praxis does and whether Shipru has it, line by line')}`;
  return [
    top(said, 'plain', numbers, { problems: [found.problem, p.problem, s.problem, told.problem] }),
    sign,
    heading('Side by side'),
    measures,
    heading('Issues, newest first'),
    issues,
  ].join('');
}
