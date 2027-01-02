/**
 * Work: a read-only board of every piece of work in flight, whoever holds it. It reads the issue ledger's plan items,
 * Shipru's issue rows and Gen's lead rows on every view, maps each source's own stages onto six
 * columns, and keeps no copy. A source that can't be read is named as not known, never shown as an empty column.
 */
import { cell, heading, type Tile, table, top } from './blocks.ts';
import { html } from './page.ts';
import {
  clock,
  fresh,
  instant,
  type Json,
  json,
  list,
  NO_PULL,
  num,
  pullRequest,
  span,
  standing,
  text,
  waitsForProof,
} from './record.ts';
import type { S3 } from './s3.ts';

/** The issue ledger's tracks and their items, written hourly. */
export const LEDGER_ROWS = 'ops/checks/issue-ledger/rows.json';
/** Gen's lead rows: one per run of a lead, keyed on `fire`. */
export const GEN_LEADS = 'ops/checks/gen-leads/latest.json';
/** The ledger runs hourly, Shipru and Gen every few minutes; past these a source is stale. */
export const MAX_MS = { ledger: 2 * 3_600_000, runner: 3_600_000 };
export const DAY_MS = 86_400_000;
/** Count stops this far back and show those whose issues are not known to be closed. */
const STOPPED_MS = 7 * DAY_MS;
/** The records the board reads: the ledger, Shipru and Gen. */
/** The records that make cards: the ledger and Shipru. Gen's lead record makes none. */
const SOURCES = 2;
/** To do shows its count and only the next few. */
const NEXT = 3;
const NEWEST = 10;
/** Time colours stay off until each step has this many measured times. */
export const MIN_SAMPLES = 20;

export const STEPS = ['waiting', 'working', 'review', 'proof', 'landed', 'stopped'] as const;
export type Step = (typeof STEPS)[number];
const COLUMN: Record<Step, string> = {
  // Not started yet, whether ready or waiting for something; a card that waits says for what.
  waiting: 'To do',
  working: 'In progress',
  review: 'In review',
  proof: 'Closed, waiting for proof',
  landed: 'Landed, last 24 hours',
  stopped: 'Stopped, last 7 days',
};
export const WHO = ['Shipru', 'Direct'] as const;
export type Who = (typeof WHO)[number];
type Stop = 'not_planned' | 'completed' | 'open' | 'unknown';
type Timed = 'working' | 'review';
type Limit = { amber: number; red: number; n: number };
export type Limits = Partial<Record<Step, Limit>>;

/** One piece of work, from whichever source holds it. */
export type Work = {
  who: Who;
  /** The holder's own name, when it says more than `who`, such as the person a plan item is assigned to. */
  holder?: string;
  key: string;
  label: string;
  url?: string;
  track: string;
  step: Step;
  /** When the work entered its step; undefined when the source does not say. */
  since?: number;
  taken?: number;
  ended?: number;
  /** A proof wait with a closure day but no exact time. */
  closedDay?: string;
  pull?: string;
  adHoc?: boolean;
  issueState?: string;
  why?: string;
  blocked?: string;
  /** Found already done: in the Landed column, but not a landing, so it counts in no landing figure. */
  found?: boolean;
  /** What the holder said about it that is not a block, such as a retry after a fix was asked for. */
  note?: string;
  order?: number;
};

export type Read = { ledger: Json; shipru: Json; gen: Json };

export async function read(s3: S3 | undefined, shipru: Json): Promise<Read> {
  const [ledger, gen] = await Promise.all([json(s3, LEDGER_ROWS), json(s3, GEN_LEADS)]);
  return { ledger, shipru, gen };
}

/** An issue's short name and address from `owner/repo#N`, `repo#N` or Shipru's `owner/repo#N:target`. */
export const issue = (item: string): { key: string; url?: string } => {
  const found = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)(?::[^\s]+)?$/.exec(item);
  return found
    ? {
        key: `${found[2]}#${found[3]}`,
        url: `https://github.com/${found[1] ?? 'nousergon'}/${found[2]}/issues/${found[3]}`,
      }
    : { key: item };
};
/** A work row without the optional fields its source left empty; `track` stays, since '' means "not in a track". */
const work = (row: { [K in keyof Work]?: Work[K] | undefined | '' }): Work =>
  Object.fromEntries(
    Object.entries(row).filter(([name, one]) => name === 'track' || (one !== undefined && one !== '')),
  ) as Work;

/** The ledger's item states as steps; it has no review state. */
export const LEDGER_STEPS: Record<string, Step> = {
  'not started': 'waiting',
  waiting: 'waiting',
  'in progress': 'working',
  done: 'landed',
  dropped: 'stopped',
};
/** Shipru's stages as steps. Already done shows with the landed work but is marked, and counts as no landing. */
const SHIPRU_STEPS: Record<string, Step> = {
  ready: 'waiting',
  drafting: 'working',
  checking: 'working',
  reviewing: 'review',
  landing: 'review',
  landed: 'landed',
  already_done: 'landed',
  stopped: 'stopped',
  withdrawn: 'stopped',
};
const FOUND = new Set(['already_done']);

/** A row that has no column: its state is not one of the source's table, or nothing names it (then it has no key). */
type Unplaced = { key: string; state: string; at: number };
type Source = {
  work: Work[];
  written?: number | undefined;
  /** The whole source was not read. Rows without a column are `unplaced` instead. */
  problem?: string;
  unplaced?: Unplaced[];
  samples?: Record<Timed, number[]>;
};
/** A lasting track has a milestone without an end date. It is never one of the sprint's. */
type Track = { title: string; rank: number | undefined; focus: boolean; lasting: boolean };
const ENDED: Step[] = ['proof', 'landed', 'stopped'];

/** Each issue's newest row, and every row that names no issue. */
function newestTries(rows: Unplaced[]): Unplaced[] {
  const newest = new Map<string, Unplaced>();
  for (const row of rows) if (row.at >= (newest.get(row.key)?.at ?? 0)) newest.set(row.key, row);
  return rows.filter((row) => !row.key || newest.get(row.key) === row);
}

/** What the board says about the issues that it leaves out, one line per source. */
function leftOut(source: string, rows: Unplaced[]): string[] {
  const count = rows.length;
  if (!count) return [];
  const states = [...new Set(rows.map((row) => [...(row.state || 'no state')].slice(0, 40).join('')))];
  const named = `${states.slice(0, 3).join(', ')}${states.length > 3 ? ' and others' : ''}`;
  return [
    `The ${source} has ${count} ${count === 1 ? 'issue' : 'issues'} in a state this page doesn't know (${named}), so the board leaves ${count === 1 ? 'it' : 'them'} out.`,
  ];
}

/** When a try began, to tell which of two is the later one. */
const startOf = (one: { taken?: number | undefined; since?: number | undefined }): number =>
  one.taken ?? one.since ?? 0;

const namedItem = (row: Json): boolean => Boolean(text(row.title) || text(row.item));

function ledger(
  found: Json,
  now: Date,
): Source & { titles: Map<string, Track>; trackOf: Map<string, string>; labels: Map<string, string> } {
  const read = fresh(found, now, MAX_MS.ledger, "issue ledger's plan", { rows: 'list' });
  if (read.problem)
    return { work: [], titles: new Map(), trackOf: new Map(), labels: new Map(), problem: read.problem };
  const rows = list(read.value.rows);
  const items = rows.filter((row) => row.table === 'item');
  const unplaced: Unplaced[] = [];
  return {
    unplaced,
    written: instant(read.value.generated_utc),
    trackOf: new Map(
      items.filter((row) => text(row.item)).map((row) => [issue(text(row.item)).key, issue(text(row.track)).key]),
    ),
    // A runner's record names only the issue; the ledger knows its title.
    labels: new Map(
      items
        .filter((row) => text(row.item) && text(row.title))
        .map((row) => [issue(text(row.item)).key, text(row.title)]),
    ),
    titles: new Map(
      rows
        .filter((row) => row.table === 'track' && text(row.track))
        .map((row) => {
          const due = text(row.due);
          const dated = instant(due) !== undefined || instant(`${due}T00:00:00Z`) !== undefined;
          const lasting = text(row.milestone).trim() !== '' && !dated;
          const title = text(row.title) || text(row.track);
          return [
            issue(text(row.track)).key,
            { title, rank: num(row.rank), focus: row.focus === true && !lasting, lasting },
          ];
        }),
    ),
    work: items.flatMap((item): Work[] => {
      const row = standing(item);
      // An open blocker can replace the ledger's reason, but cannot reopen a closed issue.
      const proof = waitsForProof(item);
      const state = text(row.state);
      // The ledger's own state decides: an open blocker must not turn an unknown one into To do.
      const known = proof || Object.hasOwn(LEDGER_STEPS, text(item.state));
      const step = proof ? 'proof' : LEDGER_STEPS[state];
      const wait = text(row.waits_for);
      const named = issue(text(row.item));
      if (!known || !step || !namedItem(row)) {
        unplaced.push({
          key: named.key,
          state: known ? 'no title or item' : text(item.state),
          at: 0,
        });
        return [];
      }
      const moved = text(row.moved_at);
      const since = proof ? instant(moved) : num(Date.parse(moved));
      const closedDay = proof && new Date(moved).toJSON()?.slice(0, 10) === moved ? moved : undefined;
      return [
        work({
          who: 'Direct',
          holder: text(row.owner) || 'unassigned',
          key: named.key,
          label: text(row.title) || named.key,
          url: text(row.url) || named.url,
          track: issue(text(row.track)).key,
          step,
          since,
          closedDay,
          issueState: step === 'stopped' ? 'not_planned' : undefined,
          ended: ENDED.includes(step) ? since : undefined,
          blocked: !wait || proof ? undefined : list(row.blockers).length ? wait : `waits for ${wait}`,
          order: num(row.order),
        }),
      ];
    }),
  };
}

const REASONS = new Map([
  ['turned_down', 'turned down by review'],
  ['out_of_attempts', 'out of attempts'],
  ['used_up', 'used up its tries'],
  ['unready', 'not ready'],
  ['no_agent', 'no writer free'],
  ['', 'no reason recorded'],
]);

function shipru(found: Json, now: Date): Source & { rows: Json[] } {
  const read = fresh(found, now, MAX_MS.runner, 'Shipru record', { rows: 'list' });
  if (read.problem) return { work: [], rows: [], problem: read.problem };
  const written = instant(read.value.generated_utc);
  const samples: Record<Timed, number[]> = { working: [], review: [] };
  const rows = list(read.value.rows);
  const unplaced: Unplaced[] = [];
  const cards = rows.flatMap((row): Work[] => {
    if (row.table !== 'issue') return [];
    const stage = text(row.stage);
    const step = Object.hasOwn(SHIPRU_STEPS, stage) ? SHIPRU_STEPS[stage] : undefined;
    const ended = instant(row.ended);
    const minutes = num(row.stage_minutes);
    // An ended row entered its step when it ended; an open one `stage_minutes` before the record was written.
    const since = ended ?? (written !== undefined && minutes !== undefined ? written - minutes * 60_000 : undefined);
    const taken = instant(row.taken);
    if (!step) {
      unplaced.push({ key: issue(text(row.item)).key, state: stage, at: startOf({ taken, since }) });
      return [];
    }
    // A withdrawal before any draft was never work.
    if (stage === 'withdrawn' && !num(row.drafts)) return [];
    if (ended !== undefined) {
      // A step's time counts only when every phase of it was recorded; a missing phase is not zero minutes.
      const sum = (...names: string[]): number | undefined => {
        const parts = names.map((name) => num(row[name]));
        return parts.every((one) => one !== undefined) ? parts.reduce((a = 0, b = 0) => a + b, 0) : undefined;
      };
      const working = sum('writing_minutes', 'checking_minutes');
      const review = sum('reviewing_minutes', 'merging_minutes');
      if (working) samples.working.push(working);
      if (review) samples.review.push(review);
    }
    const named = issue(text(row.item));
    const pull = pullRequest(row.pull);
    // A pull request offered for review is its own item, without an issue. Once Shipru lets go of it, its author has
    // it, and the record, which learns only from issues, can't say whether it is still open.
    if (step === 'stopped' && pull !== undefined && pull === named.url?.replace('/issues/', '/pull/')) return [];
    return [
      work({
        who: 'Shipru',
        key: named.key,
        label: named.key,
        url: named.url,
        track: text(row.track),
        step,
        since,
        taken,
        ended,
        pull,
        adHoc: row.ad_hoc === true || undefined,
        issueState: step === 'stopped' ? text(row.issue_state) : undefined,
        why: step === 'stopped' ? text(row.why) : undefined,
        blocked: text(row.trouble),
        found: FOUND.has(stage) || undefined,
      }),
    ];
  });
  return { work: cards, rows, samples, written, unplaced };
}

export const leadRecord = (found: Json | undefined, now: Date) =>
  fresh(found, now, MAX_MS.runner, 'Gen lead record', { rows: 'list' });

/** A lead's runs are not issues, so they make no cards; the rows feed the lead boxes. */
function gen(found: Json, now: Date): Source & { rows: Json[] } {
  const read = leadRecord(found, now);
  if (read.problem) return { work: [], rows: [], problem: read.problem };
  return { written: instant(read.value.generated_utc), rows: list(read.value.rows), work: [] };
}

/** The value below which `share` of the values fall. */
export const quantile = (values: number[], share: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
};
/**
 * The time limits for In progress and In review, in minutes, from the times measured for finished work: amber past
 * the 90th percentile, red past twice it. A step with fewer than MIN_SAMPLES measured times has no limit, so a guess
 * never colours a card.
 */
export function limits(samples: Record<Timed, number[]>): Limits {
  const out: Limits = {};
  for (const step of ['working', 'review'] as const) {
    const values = samples[step];
    if (values.length < MIN_SAMPLES) continue;
    const amber = quantile(values, 0.9);
    out[step] = { amber, red: 2 * amber, n: values.length };
  }
  return out;
}

/**
 * One card per issue. Keep the original run for the tiles when the board shows a later direct try.
 */
export function gather(found: Read, now: Date) {
  const generator = gen(found.gen, now);
  const runner = shipru(found.shipru, now);
  const runners = [runner];
  const plan = ledger(found.ledger, now);
  // The ledger owns the track of a plan item; work outside the plan keeps its runner's track.
  const planned = new Map(plan.work.map((one) => [one.key, one]));
  const unplaced = runner.unplaced ?? [];
  const held = new Set([...runners.flatMap((source) => source.work), ...unplaced].map((one) => one.key));
  // A row that names no issue holds none.
  held.delete('');
  // A runner that tried an issue more than once shows only its latest try.
  const latest = new Map<string, Work>();
  for (const one of runners.flatMap((source) => source.work)) {
    const id = `${one.who} ${one.key}`;
    const seen = latest.get(id);
    if (!seen || startOf(one) >= startOf(seen)) latest.set(id, one);
  }
  // An issue whose latest try has no column is left out and said, never shown by an older try or as free to start.
  const untold = newestTries(unplaced).filter((one) => {
    const seen = one.key ? latest.get(`Shipru ${one.key}`) : undefined;
    return !seen || one.at >= startOf(seen);
  });
  for (const one of untold) latest.delete(`Shipru ${one.key}`);
  // A date-only close wins through that UTC day. With a precise time, only a later close wins.
  const ran = [...latest.values()].map((row): Work => {
    const one = {
      ...row,
      track: plan.trackOf.get(row.key) ?? row.track,
      label: plan.labels.get(row.key) ?? row.label,
    };
    const item = planned.get(one.key);
    // Keep the plan item's GitHub blockers when the runner reports none of its own.
    if (item?.blocked?.startsWith('blocked by')) one.blocked ??= item.blocked;
    if (!item || one.since === undefined) return one;
    if (!ENDED.includes(item.step) || ENDED.includes(one.step)) return one;
    const moved = new Date(one.since).toJSON();
    const ended = item.closedDay
      ? moved && item.closedDay >= moved.slice(0, 10)
      : item.ended !== undefined && item.ended > one.since;
    return ended
      ? work({
          ...one,
          step: item.step,
          issueState: item.issueState,
          since: item.ended,
          ended: item.ended,
          closedDay: item.closedDay,
          blocked: undefined,
        })
      : one;
  });
  const totals = [...ran, ...plan.work.filter((one) => !held.has(one.key))];
  return {
    totals,
    work: totals.map((one) => {
      if (one.step !== 'stopped' || one.since === undefined) return one;
      const item = planned.get(one.key);
      return item && item.step !== 'waiting' && item.since !== undefined && item.since > one.since ? item : one;
    }),
    titles: plan.titles,
    generator,
    runner,
    plan,
    problems: [
      ...[generator, ...runners, plan]
        .map((source) => source.problem)
        .filter((one): one is string => one !== undefined),
      ...leftOut('Shipru record', untold),
      ...leftOut(
        'issue ledger',
        newestTries(plan.unplaced ?? []).filter((one) => !held.has(one.key)),
      ),
    ],
    samples: runner.samples ?? { working: [], review: [] },
  };
}

export const GEN_ISSUE = /^[\w.-]+\/[\w.-]+#\d+$/;
/** A lead's state in plain words; undefined when its step is unknown, and `ended` when it has no run left. */
function leadState(row: Json) {
  const run = num(row.run);
  const runs = num(row.runs);
  const known =
    run !== undefined &&
    runs !== undefined &&
    Number.isSafeInteger(run) &&
    Number.isSafeInteger(runs) &&
    run > 0 &&
    run <= runs;
  const progress = known ? `run ${run} of ${runs}` : 'run not known';
  const asks = Array.isArray(row.needs_person) && row.needs_person.length > 0;
  const step = text(row.step);
  const running = step === 'working' || step === 'waiting';
  // The step is checked first and a used-up lead has ended, so a question can neither hide an unknown step nor
  // keep an ended lead on the board.
  const base: Record<string, string | undefined> = {
    working: 'working',
    waiting: 'waiting',
    stopped: 'stopped, needs you',
    review: !known ? 'run done, next not known' : run === runs ? 'ended' : 'waiting for its next run',
  };
  const found = Object.hasOwn(base, step) ? base[step] : undefined;
  const state = found && asks && found !== 'ended' && step !== 'stopped' ? 'needs you' : found;
  return { state, progress, running };
}

function linked(label: string, url: string | undefined): string {
  const href = url && URL.parse(url);
  return href && href.protocol === 'https:' && !href.username && !href.password
    ? cell({ text: label, href: href.href })
    : html(label);
}

function questions(value: unknown): string {
  if (!Array.isArray(value)) return 'not known';
  return list(value)
    .map((entry) => {
      const item = text(entry.item);
      const question = text(entry.question);
      return GEN_ISSUE.test(item) && question ? `${item} — ${question}` : 'not known';
    })
    .join(' · ');
}

// Day and night edges in box order.
const PALETTE = [
  ['#1e54ce', '#80baff'],
  ['#126d35', '#72dc91'],
  ['#8127cc', '#cf99ff'],
  ['#086580', '#55dafa'],
  ['#be229e', '#ff91e5'],
  ['#45680c', '#b7df68'],
  ['#4f46be', '#aaa4ff'],
  ['#0d6961', '#53e0c9'],
];

// Keep existing issue links. Plain keys must not collide with those links, the fallback or the list separator.
const OTHER_KEY = 'other';
const OTHER_NAME = 'Other fixes and improvements';
const ISSUE_LINK = /^[\w.-]+-\d+$/;
function leadKey(track: string): string {
  if (!track) return OTHER_KEY;
  if (/^[\w.-]+#\d+$/.test(track)) return track.replace('#', '-');
  if (track === OTHER_KEY || ISSUE_LINK.test(track) || track.startsWith(':') || track.includes(','))
    return `:${encodeURIComponent(track.toWellFormed())}`;
  return track;
}

function firstReviews(leads: { name: string; planned: Set<string> }[], runner: ReturnType<typeof shipru>, now: Date) {
  if (runner.problem) return `<p class="problem">First reviews are not known. ${html(runner.problem)}</p>`;
  const recent = (value: unknown) => {
    const time = instant(value);
    return time !== undefined && time <= now.getTime() && time >= now.getTime() - 7 * DAY_MS;
  };
  const reviews = runner.rows.filter(
    (row) =>
      row.table === 'review' &&
      row.first === true &&
      row.whose === 'own' &&
      typeof row.refused === 'boolean' &&
      recent(row.at),
  );
  const low = runner.rows.filter((row) => row.table === 'issue' && row.complexity === 'low' && recent(row.ended));
  const passed = (rows: Json[]) => {
    const count = rows.filter((row) => row.refused === false).length;
    return `${count} of ${rows.length}${rows.length < 5 ? '' : ` (${Math.round((100 * count) / rows.length)}%)`}`;
  };
  const rows = leads.map(({ name, planned }) => {
    const wrote = (row: Json) => planned.has(issue(text(row.item)).key);
    const steps = low.filter(wrote).map((row) => SHIPRU_STEPS[text(row.stage)]);
    const built = steps.filter((step) => step === 'landed').length;
    const stopped = steps.filter((step) => step === 'stopped').length;
    return { cells: [name, passed(reviews.filter(wrote)), `${built} built, ${stopped} stopped`] };
  });
  return (
    `<p class="note">First reviews passed in the last 7 days across all Shipru&#39;s own drafts: ${passed(reviews)}.</p>` +
    table(['Lead', 'First reviews passed', 'Low complexity (no review)'], rows, 'No leads.')
  );
}

/** Use the runs and plan before the board merges work by issue or applies its holder filter. */
function genLeads(
  generator: ReturnType<typeof gen>,
  runner: ReturnType<typeof shipru>,
  plan: ReturnType<typeof ledger>,
  now: Date,
) {
  const unknown = (why: string) => ({
    running: 'not known',
    states: undefined,
    body: `<p class="problem">${html(`Gen's leads are not known. ${why} First reviews are not known.`)}</p>`,
  });
  if (generator.problem) return unknown(generator.problem);
  const latest = new Map<string, { row: Json; taken: number; planned: Set<string> }>();
  for (const row of generator.rows) {
    if (!text(row.table)) return unknown('The Gen lead record has an unreadable row.');
    if (row.table !== 'lead_run') continue;
    const taken = instant(row.taken);
    if (!GEN_ISSUE.test(text(row.track)) || taken === undefined || taken > now.getTime())
      return unknown('A run lacks a valid track or start time.');
    const track = issue(text(row.track)).key;
    const seen = latest.get(track);
    const planned = seen?.planned ?? new Set<string>();
    if (Array.isArray(row.planned)) {
      for (const item of row.planned)
        if (typeof item === 'string' && GEN_ISSUE.test(item)) planned.add(issue(item).key);
    }
    if (!seen || taken >= seen.taken) latest.set(track, { row, taken, planned });
  }
  const leads = [];
  const states = new Map<string, { state: string; details: string }>();
  for (const [track, { row, taken, planned }] of latest) {
    const { state, progress, running } = leadState(row);
    if (!state) return unknown('A lead has an unknown step.');
    // A lead whose runs are used up has ended; a trial on a track the plan no longer lists is not a lead.
    if (state === 'ended' || (!plan.problem && !plan.titles.has(track))) continue;
    const name = plan.titles.get(track)?.title ?? track;
    leads.push({ track, name, planned, running });
    const reason = row.step === 'stopped' ? ` (${text(row.reason) || 'reason not known'})` : '';
    const asks = questions(row.needs_person);
    const details = `${progress}, model ${text(row.model) || 'not known'} · ${clock(new Date(taken))}${reason}${asks ? ` · Waits for Brian: ${asks}` : ''}`;
    states.set(track, { state, details });
  }
  const number = (key: string) => Number(key.split('#')[1]);
  leads.sort((a, b) => number(a.track) - number(b.track) || a.track.localeCompare(b.track));
  return {
    running: String(leads.filter((one) => one.running).length),
    states,
    body: leads.length ? firstReviews(leads, runner, now) : '',
  };
}

function boxes(groups: Group[], states: ReturnType<typeof genLeads>['states'], view: URLSearchParams) {
  const selected = new Set(view.get('leads')?.split(',').filter(Boolean));
  const only = view.get('only') === '1';
  const switchView = new URLSearchParams(view);
  if (only) switchView.delete('only');
  else switchView.set('only', '1');
  const toggle = `<a role="switch" aria-checked="${only}" href="?${html(switchView.toString())}">Show only selected</a>`;
  const box = (group: Group, index: number) => {
    const { track, name, cards } = group;
    const pair = PALETTE[index];
    const colour = pair && `--day:${pair[0]};--night:${pair[1]}`;
    const key = leadKey(track);
    const on = selected.has(key);
    if (on && colour) group.colour = colour;
    const next = new URLSearchParams(view);
    const keys = new Set(selected);
    if (on) keys.delete(key);
    else keys.add(key);
    if (keys.size) next.set('leads', [...keys].join(','));
    else next.delete('leads');
    const lead = states?.get(track);
    const title = lead ? ` title="${html(lead.details)}"` : '';
    const count = (step: Step) => cards.filter((one) => one.step === step).length;
    const counts = STEPS.filter((step) => !ENDED.includes(step))
      .map((step) => `${count(step)} ${COLUMN[step].toLowerCase()}`)
      .join(' · ');
    const facts = [counts, lead?.state, !colour && 'no color'].filter(Boolean).join(' · ');
    return `<a class="lead${colour ? ' tinted' : ''}"${colour ? ` style="${colour}"` : ''} role="switch" aria-checked="${on}" href="?${html(next.toString())}"${title}>${html(name || OTHER_NAME)}<small>${facts}</small></a>`;
  };
  // Lasting tracks get a line of their own, so what comes after them starts another.
  const lines: { lasting: boolean; boxes: string[] }[] = [];
  for (const [index, group] of groups.entries()) {
    const line = lines.at(-1);
    if (line?.lasting === group.lasting) line.boxes.push(box(group, index));
    else lines.push({ lasting: group.lasting, boxes: [box(group, index)] });
  }
  const body = lines
    .map(({ lasting, boxes }) => {
      const label = lasting ? '<small>Lasting tracks, no end date</small> ' : '';
      return `<p class="leads">${label}${boxes.join('')}</p>`;
    })
    .join('');
  return { selected, body: body && toggle + body };
}

type Late = 'slow' | 'very slow' | undefined;
/** Limits are measured on runners' steps, which take minutes; a plan item held by a person runs for days and is not timed. */
const late = (one: Work, now: Date, limit: Limit | undefined): Late => {
  if (!limit || one.since === undefined || one.who === 'Direct') return undefined;
  const minutes = (now.getTime() - one.since) / 60_000;
  return minutes > limit.red ? 'very slow' : minutes > limit.amber ? 'slow' : undefined;
};
const SHADE: Record<NonNullable<Late>, string> = { slow: '#fde9c8', 'very slow': '#fdd8d8' };

const closure = (one: Work): string =>
  one.closedDay ?? (one.since === undefined ? '' : (new Date(one.since).toJSON() ?? ''));

/** Waiting in the plan's own order; ended work newest first; open work oldest first, so what has sat longest is on top. */
const placed = <T extends Work>(step: Step, all: T[]): T[] =>
  step === 'waiting'
    ? [...all].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || (a.since ?? 0) - (b.since ?? 0))
    : ENDED.includes(step)
      ? [...all].sort((a, b) => closure(b).localeCompare(closure(a)))
      : [...all].sort((a, b) => (a.since ?? Number.POSITIVE_INFINITY) - (b.since ?? Number.POSITIVE_INFINITY));

/** A card: its name opens its path (each move and run, with the issue and pull request linked there); slowness and
 * blocks are said in words. The link is relative to /p/, so a card shown on another page (slice) still opens Work. A
 * card with no issue key links to its issue or pull request. */
function card(one: Work, now: Date, limit: Limit | undefined, track: string, colour?: string): string {
  const slow = late(one, now, limit);
  const name = one.label.length > 70 ? `${one.label.slice(0, 69)}…` : one.label;
  const link = /#\d+$/.test(one.key)
    ? `<a href="work?${html(new URLSearchParams({ item: one.key }).toString())}">${html(name)}</a>`
    : linked(name, one.step === 'review' && one.pull ? one.pull : one.url);
  const since = one.since === undefined ? 'time not recorded' : span(now.getTime() - one.since);
  const facts = [
    track,
    one.holder && one.holder !== one.who ? `${one.who}, ${one.holder}` : one.who,
    one.step === 'proof' ? `closed ${closure(one).slice(0, 10) || 'date not known'}, no proof yet` : since,
    // Only review needs a pull request: writing comes before one, and landed work may be proved by a comment.
    one.step === 'review' && one.who !== 'Direct' && !one.pull ? NO_PULL : undefined,
    slow,
    one.found ? 'found already done, nothing to change' : undefined,
    one.note,
    one.adHoc ? 'ad hoc' : undefined,
    one.blocked ? `blocked: ${one.blocked}` : undefined,
  ].filter(Boolean);
  const styles = [slow && `background:${SHADE[slow]}`, colour].filter(Boolean).join(';');
  const style = styles ? ` style="${styles}"` : '';
  return `<div class="card${slow ? ' late' : ''}${colour ? ' tinted' : ''}${one.blocked ? ' blocked' : ''}"${style}>${link}<small>${html(facts.join(' · '))}</small></div>`;
}

type Group = { colour?: string; track: string; lasting: boolean; name: string; cards: Work[]; stops: Stop[] };

/** Focus first, then other tracks, then lasting ones, each by rank with unranked tracks by name. Unlisted work comes last. */
function boardGroups(all: Work[], plan: ReturnType<typeof ledger>, now: Date): Group[] {
  const { titles } = plan;
  const recent = all.filter(
    (one) =>
      (one.step !== 'landed' || (one.since !== undefined && now.getTime() - one.since <= DAY_MS)) &&
      (one.step !== 'stopped' || (one.since !== undefined && now.getTime() - one.since <= STOPPED_MS)),
  );
  const place = (track: string): number => titles.get(track)?.rank ?? Number.POSITIVE_INFINITY;
  const focus = (track: string) => Number(titles.get(track)?.focus === true);
  return [
    ...Map.groupBy(recent, (one) => {
      const key = issue(one.track).key;
      return key && titles.has(key) ? key : '';
    }),
  ]
    .map(([track, items]) => {
      const stops: Stop[] = [];
      const cards = items.flatMap((one): Work[] => {
        if (one.step !== 'stopped') return [one];
        // A queued pull is in review on the board, but remains a stopped run for the top tiles.
        if (one.why === 'unready' && one.pull) return [{ ...one, step: 'review' }];
        const state = one.issueState;
        if (state === 'completed' || state === 'not_planned') {
          stops.push(state);
          return [];
        }
        stops.push(state === 'open' ? 'open' : 'unknown');
        const why = one.why ?? '';
        const reason = REASONS.get(why) ?? why;
        return [{ ...one, note: state === 'open' ? reason : `${reason} · state not known` }];
      });
      return {
        track,
        lasting: titles.get(track)?.lasting === true,
        cards,
        stops,
        name: plan.problem ? 'Tracks not known' : (titles.get(track)?.title ?? ''),
      };
    })
    .sort(
      (a, b) =>
        Number(!a.track) - Number(!b.track) ||
        Number(a.lasting) - Number(b.lasting) ||
        focus(b.track) - focus(a.track) ||
        place(a.track) - place(b.track) ||
        a.name.localeCompare(b.name),
    );
}

/** One row across all tracks, with a separate To do allowance for each track. */
function board(shown: Group[], now: Date, rules: Limits, unknown: boolean): string {
  const stops = shown.flatMap((row) => row.stops);
  const count = (state: Stop) => stops.filter((one) => one === state).length;
  const summary = stops.length
    ? `<p class="note">${COLUMN.stopped}: ${count('not_planned')} closed as not needed, ${count('completed')} done another way, ${count('open')} still open (below), ${count('unknown')} not known.</p>`
    : '';
  const visible = shown.filter((row) => row.cards.length);
  if (visible.length === 0)
    return `${summary}<p>${unknown ? 'Not known: a record above could not be read, so an empty board proves nothing.' : 'No work on the board.'}</p>`;
  const cells = STEPS.map((step) => {
    let total = 0;
    const here = visible.flatMap(({ cards, name, colour }) => {
      const items = cards.filter((one) => one.step === step);
      total += items.length;
      const next = step === 'waiting' ? placed(step, items).slice(0, NEXT) : items;
      return next.map((one) => ({ ...one, name: name || one.track || OTHER_NAME, colour }));
    });
    const ordered = step === 'waiting' ? here : placed(step, here);
    const cards = ordered.map((one) => card(one, now, rules[step], one.name, one.colour));
    if (step === 'proof' && cards.length > NEWEST) {
      const more = cards.splice(NEWEST);
      cards.push(`<details><summary>${more.length} more</summary>${more.join('')}</details>`);
    }
    const more = total > here.length ? `<small>and ${total - here.length} more</small>` : '';
    return `<td>${total ? `<b>${total}</b>` : ''}${cards.join('')}${more}</td>`;
  });
  return `${summary}<div class="board"><table><thead><tr>${STEPS.map((step) => `<th>${html(COLUMN[step])}</th>`).join('')}</tr></thead><tbody><tr>${cells.join('')}</tr></tbody></table></div>`;
}

/** The holder a page view asks for, from its `who` query value; anything else is everyone. */
export const holder = (value: string | null | undefined): Who | undefined =>
  WHO.find((one) => one.toLowerCase() === (value ?? '').toLowerCase());

/** One holder's slice of the board, for its own page; every record problem is said, never shown as an empty board. */
export function slice(found: Read, who: Who, now: Date): string {
  const { work: all, plan, problems, samples } = gather(found, now);
  const groups = boardGroups(
    all.filter((one) => one.who === who),
    plan,
    now,
  );
  return `${problems.map((one) => `<p class="problem">${html(one)}</p>`).join('')}${board(groups, now, limits(samples), problems.length > 0)}`;
}

/** Work by holder and track. Keep the selected filters in the query the shell will use to refresh the board. */
export function page(found: Read, now: Date, who?: Who, query = new URLSearchParams()): string {
  const { work: gathered, totals, problems, samples, generator, runner, plan } = gather(found, now);
  const held = (one: Work) => !who || one.who === who;
  const all = totals.filter(held);
  const groups = boardGroups(gathered.filter(held), plan, now);
  query.delete('track');
  const rules = limits(samples);
  const recent = (one: Work, span: number): boolean => one.ended !== undefined && now.getTime() - one.ended <= span;
  // Work found already done is shown with the landed work but is not a landing, so it counts in neither figure.
  const landed = all.filter((one) => one.step === 'landed' && !one.found && recent(one, DAY_MS));
  const leads = all
    .filter((one) => one.step === 'landed' && !one.found && one.taken !== undefined && recent(one, 7 * DAY_MS))
    .map((one) => (one.ended ?? 0) - (one.taken ?? 0));
  const open = all.filter((one) => one.step === 'working' || one.step === 'review');
  // Stuck is work someone has started that is blocked or far over its usual time; a blocked item not yet started is waiting.
  const stuck = open.filter((one) => one.blocked !== undefined || late(one, now, rules[one.step]) === 'very slow');
  const timed = Object.keys(rules).length > 0;
  // With no record read, a zero would claim that nothing happened: every count is then not known.
  const missing = [plan, runner].filter((source) => source.problem !== undefined).length;
  const none = missing === SOURCES;
  const count = (value: number): string => (none ? 'not known' : String(value));
  const age = ({ written }: Source): string => {
    if (written === undefined || written > now.getTime()) return 'not known';
    const minutes = Math.floor((now.getTime() - written) / 60_000);
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  };
  // Accept plain ledger keys as well as issue links retained across refreshes.
  const keys = query.get('leads');
  const valid = new Set([OTHER_KEY]);
  for (const track of plan.titles.keys()) valid.add(leadKey(track));
  const invalid =
    query.getAll('leads').length > 1 ||
    query.getAll('only').length > 1 ||
    (query.has('only') && query.get('only') !== '1') ||
    (keys !== null && keys !== '' && keys.split(',').some((key) => !ISSUE_LINK.test(key) && !valid.has(key)));
  if (invalid) {
    query.delete('leads');
    query.delete('only');
  }
  const only = query.has('only');
  const view = (holder?: Who) => {
    const params = new URLSearchParams();
    if (holder) params.set('who', holder.toLowerCase());
    if (!invalid && keys !== null) params.set('leads', keys);
    if (only) params.set('only', '1');
    return params;
  };
  const section = genLeads(generator, runner, plan, now);
  const tracks = boxes(
    groups.filter((group) => group.cards.length),
    section.states,
    view(who),
  );
  const shown =
    only && tracks.selected.size && !plan.problem
      ? groups.filter((group) => tracks.selected.has(leadKey(group.track)))
      : groups;
  const numbers: Tile[] = [
    { label: "Gen's leads running", value: section.running, note: 'across all tracks' },
    { label: 'Landed, last 24 hours', value: count(landed.length), note: who ?? 'every holder' },
    {
      label: 'Usual time from start to landing',
      value: leads.length ? span(quantile(leads, 0.5)) : 'not known',
      note: `middle of ${leads.length} in the last 7 days; plan items have no start time`,
    },
    { label: 'In progress or in review', value: count(open.length), note: 'now' },
    {
      label: 'Stuck',
      value: count(stuck.length),
      note: timed ? 'started, and blocked or red for time' : 'started and blocked; time colours are off',
    },
  ];
  const said = none
    ? 'Not known: no record of work could be read.'
    : `${who ? `${who}: ` : ''}${open.length} pieces of work in progress or in review; ${landed.length} landed in the last 24 hours.${missing ? ` ${missing} of ${SOURCES} records could not be read, so these counts leave out their work.` : ''}`;
  const measured = STEPS.flatMap((step) => {
    const rule = rules[step];
    return rule
      ? [
          `${COLUMN[step]} turns amber past ${span(rule.amber * 60_000)} and red past ${span(rule.red * 60_000)} (${rule.n} finished issues measured)`,
        ]
      : [];
  });
  const colours = timed
    ? `${measured.join('; ')}. The limits come from Shipru's measured step times.`
    : `Time colours are off until ${MIN_SAMPLES} finished issues have measured times for a step; there are ${samples.working.length} for In progress and ${samples.review.length} for In review.`;
  const choice = (one?: Who) => {
    const label = one ?? 'everyone';
    return one === who ? `<b>${label}</b>` : `<a href="?${html(view(one).toString())}">${label}</a>`;
  };
  const choices = [choice(), ...WHO.map(choice)];
  return [
    top(said, 'plain', numbers, { problems }),
    heading('Tracks'),
    '<p class="note">Select tracks to color their cards. This week’s focus tracks come first, then the other tracks in priority order, then the lasting tracks.</p>',
    tracks.body,
    section.body,
    heading('Board'),
    `<p class="as-of">Issue ledger written ${age(plan)}; Shipru ${age(runner)}; Gen's leads ${age(generator)}</p>`,
    `<p class="note">${html(colours)} Blocked work stays in its column and says why. To do shows the next ${NEXT} of each track. Proof is a merged pull request that closes the issue or a <code>${html('Proof: <link>')}</code> comment.</p>`,
    `<p class="note">Show: ${choices.join(' · ')}. Shipru is the runner. Direct is a plan item that no runner holds: a person or a session works it, or it waits.</p>`,
    invalid ? '<p class="problem">Invalid lead selection.</p>' : '',
    board(shown, now, rules, problems.length > 0),
  ].join('');
}
