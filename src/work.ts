/**
 * Work: a read-only board of every piece of work in flight, whoever holds it. It reads the issue ledger's plan items,
 * Shipru's issue rows and Gen's lead rows on every view, maps each source's own stages onto five
 * columns, and keeps no copy. A source that can't be read is named as not known, never shown as an empty column.
 */
import { cell, heading, type Tile, top } from './blocks.ts';
import { html } from './page.ts';
import { clock, fresh, instant, type Json, json, list, num, standing, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The issue ledger's tracks and their items, written hourly. */
export const LEDGER_ROWS = 'ops/checks/issue-ledger/rows.json';
/** Gen's lead rows: one per run of a lead, keyed on `fire`. */
export const GEN_LEADS = 'ops/checks/gen-leads/latest.json';
/** The ledger runs hourly, Shipru and Gen every few minutes; past these a source is stale. */
const MAX_MS = { ledger: 2 * 3_600_000, runner: 3_600_000 };
const DAY_MS = 86_400_000;
/** Stopped work stays on the board this long: it needs a decision or a new start. */
const STOPPED_MS = 7 * DAY_MS;
/** The records the board reads: the ledger, Shipru and Gen. */
const SOURCES = 3;
/** To do shows its count and only the next few. */
const NEXT = 3;
/** Time colours stay off until each step has this many measured times. */
export const MIN_SAMPLES = 20;

export const STEPS = ['waiting', 'working', 'review', 'landed', 'stopped'] as const;
export type Step = (typeof STEPS)[number];
const COLUMN: Record<Step, string> = {
  // Not started yet, whether ready or waiting for something; a card that waits says for what.
  waiting: 'To do',
  working: 'In progress',
  review: 'In review',
  landed: 'Landed, last 24 hours',
  stopped: 'Stopped, last 7 days',
};
export const WHO = ['Gen', 'Shipru', 'Direct'] as const;
export type Who = (typeof WHO)[number];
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
  pull?: string;
  blocked?: string;
  /** Found already done: in the Landed column, but not a landing, so it counts in no landing figure. */
  found?: boolean;
  /** What the holder said about it that is not a block, such as a retry after a fix was asked for. */
  note?: string;
  order?: number;
};

export type Read = { ledger: Json; shipru: Json; gen: Json };

export async function read(s3: S3 | undefined, shipru: string | undefined): Promise<Read> {
  if (s3 === undefined) return { ledger: {}, shipru: {}, gen: {} };
  const [ledger, other, gen] = await Promise.all([json(s3, LEDGER_ROWS), json(s3, shipru), json(s3, GEN_LEADS)]);
  return { ledger, shipru: other, gen };
}

const at = (value: unknown): number | undefined => {
  const moment = Date.parse(text(value));
  return Number.isNaN(moment) ? undefined : moment;
};
/** An issue's short name and address from `owner/repo#N`, `repo#N` or Shipru's `owner/repo#N:target`. */
const issue = (item: string): { key: string; url?: string } => {
  const found = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)/.exec(item);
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
const LEDGER_STEPS: Record<string, Step> = {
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

type Source = { work: Work[]; problem?: string; samples?: Record<Timed, number[]> };
type Track = { focus: boolean; title: string; url: string; rank: number | undefined };
const ENDED: Step[] = ['landed', 'stopped'];

const namedItem = (row: Json): boolean => Boolean(text(row.title) || text(row.item));

function ledger(found: Json, now: Date): Source & { titles: Map<string, Track>; items?: Json[] } {
  const read = fresh(found, now, MAX_MS.ledger, "issue ledger's plan", { rows: 'list' });
  if (read.problem) return { work: [], titles: new Map(), problem: read.problem };
  const rows = list(read.value.rows);
  const items = rows.filter((row) => row.table === 'item').map(standing);
  // An unreadable row could belong to any track. Keep the board's usable cards but don't claim a complete list.
  const complete =
    rows.every((row) => text(row.table)) && items.every((row) => row.track === null || typeof row.track === 'string');
  return {
    ...(complete ? { items } : {}),
    titles: new Map(
      rows
        .filter((row) => row.table === 'track')
        .map((row) => [
          text(row.track),
          {
            focus: row.focus === true,
            title: text(row.title) || text(row.track),
            url: text(row.url),
            rank: num(row.rank),
          },
        ]),
    ),
    work: items.flatMap((row): Work[] => {
      const step = LEDGER_STEPS[text(row.state)];
      if (!step || !namedItem(row)) return [];
      const named = issue(text(row.item));
      return [
        work({
          who: 'Direct',
          holder: text(row.owner) || 'unassigned',
          key: named.key,
          label: text(row.title) || named.key,
          url: text(row.url) || named.url,
          track: text(row.track),
          step,
          since: at(row.moved_at),
          ended: ENDED.includes(step) ? at(row.moved_at) : undefined,
          blocked: list(row.blockers).length
            ? text(row.waits_for)
            : text(row.waits_for)
              ? `waits for ${text(row.waits_for)}`
              : undefined,
          order: num(row.order),
        }),
      ];
    }),
  };
}

function shipru(found: Json, now: Date): Source {
  const read = fresh(found, now, MAX_MS.runner, 'Shipru record', { rows: 'list' });
  if (read.problem) return { work: [], problem: read.problem };
  const written = at(read.value.generated_utc);
  const samples: Record<Timed, number[]> = { working: [], review: [] };
  const rows = list(read.value.rows).flatMap((row): Work[] => {
    const stage = text(row.stage);
    const step = SHIPRU_STEPS[stage];
    // A withdrawal before any draft was never work.
    if (row.table !== 'issue' || !step || (stage === 'withdrawn' && !num(row.drafts))) return [];
    const ended = at(row.ended);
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
    const minutes = num(row.stage_minutes);
    const named = issue(text(row.item));
    return [
      work({
        who: 'Shipru',
        key: named.key,
        label: named.key,
        url: named.url,
        track: text(row.track),
        step,
        // An ended row entered its step when it ended; an open one `stage_minutes` before the record was written.
        since: ended ?? (written !== undefined && minutes !== undefined ? written - minutes * 60_000 : undefined),
        taken: at(row.taken),
        ended,
        pull: text(row.pull).includes('/pull/') ? text(row.pull) : undefined,
        blocked: text(row.trouble),
        found: FOUND.has(stage) || undefined,
      }),
    ];
  });
  return { work: rows, samples };
}

function gen(found: Json, now: Date): Source & { rows: Json[] } {
  const read = fresh(found, now, MAX_MS.runner, 'Gen lead record', { rows: 'list' });
  if (read.problem) return { work: [], rows: [], problem: read.problem };
  const rows = list(read.value.rows);
  return {
    rows,
    work: rows.flatMap((row): Work[] => {
      const step = STEPS.find((one) => one === text(row.step));
      if (row.table !== 'lead_run' || !step) return [];
      // The item is set once the run opens its pull request; until then the run is known by its fire.
      const named = text(row.item) ? issue(text(row.item)) : { key: text(row.fire) || text(row.track), url: undefined };
      if (!named.key) return [];
      const ended = at(row.ended);
      return [
        work({
          who: 'Gen',
          holder: text(row.who),
          key: named.key,
          label: named.key,
          url: named.url,
          track: text(row.track),
          step,
          since: at(row.since) ?? ended,
          taken: at(row.taken),
          ended,
          pull: text(row.pull),
          note: text(row.reason),
        }),
      ];
    }),
  };
}

/** The value below which `share` of the values fall. */
const quantile = (values: number[], share: number): number => {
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
 * Every source's work, one card per issue. A runner's row wins over the plan's row for the same issue, except that an
 * issue the ledger has closed since the runner's row last moved is landed or stopped: Gen never writes landed itself.
 */
export function gather(found: Read, now: Date) {
  const generator = gen(found.gen, now);
  const runners = [generator, shipru(found.shipru, now)];
  const plan = ledger(found.ledger, now);
  // The ledger owns the track of a plan item; work outside the plan keeps its runner's track.
  const trackOf = new Map(plan.work.map((one) => [one.key, one.track]));
  const closed = new Map(plan.work.filter((one) => ENDED.includes(one.step)).map((one) => [one.key, one]));
  // A runner holding a plan item keeps the item's GitHub blockers when it reports none of its own.
  const blockedOf = new Map(
    plan.work.filter((one) => one.blocked?.startsWith('blocked by')).map((one) => [one.key, one.blocked]),
  );
  const held = new Set(runners.flatMap((source) => source.work.map((one) => one.key)));
  // A runner that tried an issue more than once shows only its latest try.
  const latest = new Map<string, Work>();
  for (const one of runners.flatMap((source) => source.work)) {
    const id = `${one.who} ${one.key}`;
    const seen = latest.get(id);
    if (!seen || (one.taken ?? one.since ?? 0) >= (seen.taken ?? seen.since ?? 0)) latest.set(id, one);
  }
  // Only a closure known to be later than the runner's last move ends its row; an unknown time ends nothing.
  const ran = [...latest.values()].map((row): Work => {
    const one = {
      ...row,
      track: trackOf.get(row.key) ?? row.track,
    };
    const blocked = one.blocked ?? blockedOf.get(one.key);
    if (blocked !== undefined) one.blocked = blocked;
    const end = closed.get(one.key);
    return end?.ended !== undefined && one.since !== undefined && !ENDED.includes(one.step) && end.ended > one.since
      ? work({ ...one, step: end.step, since: end.ended, ended: end.ended, blocked: undefined })
      : one;
  });
  return {
    work: [...ran, ...plan.work.filter((one) => !held.has(one.key))],
    titles: plan.titles,
    generator,
    plan,
    problems: [...runners, plan].map((source) => source.problem).filter((one): one is string => one !== undefined),
    samples: runners[1]?.samples ?? { working: [], review: [] },
  };
}

const span = (ms: number): string => {
  const minutes = ms / 60_000;
  return minutes < 60
    ? `${Math.max(0, Math.round(minutes))} min`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)} h`
      : `${Math.round(minutes / 1440)} days`;
};

const TOP_ISSUES = 5;
const GEN_ISSUE = /^[\w.-]+\/[\w.-]+#\d+$/;
const UNCERTAIN = 'ended, not known whether more runs follow';
const LEAD_ORDER = ['running', 'waiting', 'used its runs', 'stopped', UNCERTAIN];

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
  switch (row.step) {
    case 'waiting':
    case 'working':
      return { state: 'running', progress };
    case 'stopped':
      return { state: 'stopped', progress };
    case 'review':
      return { state: !known ? UNCERTAIN : run === runs ? 'used its runs' : 'waiting', progress };
    default:
      return { state: undefined, progress };
  }
}

function linked(label: string, url: string | undefined): string {
  const href = url && URL.parse(url);
  return href && href.protocol === 'https:' && !href.username && !href.password
    ? cell({ text: label, href: href.href })
    : html(label);
}

function topIssues(items: Json[] | undefined, now: Date): string {
  if (!items || items.some((row) => !Object.hasOwn(LEDGER_STEPS, text(row.state)))) return '<p>issues not known</p>';
  const open = items.filter((row) => row.state !== 'done' && row.state !== 'dropped');
  if (!open.length) return '<p>No open issues.</p>';
  if (open.some((row) => num(row.order) === undefined || !namedItem(row))) return '<p>issues not known</p>';
  const lines = open
    .sort((a, b) => Number(a.order) - Number(b.order))
    .map((row) => {
      const named = issue(text(row.item));
      const title = linked(text(row.title) || named.key, text(row.url) || named.url);
      const moved = instant(row.moved_at);
      const age = moved === undefined || moved > now.getTime() ? 'time not known' : span(now.getTime() - moved);
      const wait = text(row.waits_for);
      return `<li>${title} · ${html(`${row.state}, ${age}${wait ? `, for ${wait}` : ''}`)}</li>`;
    });
  const more = lines.slice(TOP_ISSUES);
  return `<ul>${lines.slice(0, TOP_ISSUES).join('')}</ul>${more.length ? `<details><summary>${more.length} more</summary><ul>${more.join('')}</ul></details>` : ''}`;
}

function leadIssues(value: unknown, asks = false): string {
  if (!Array.isArray(value)) return 'not known';
  const entries = asks ? list(value) : value.map((item) => ({ item, question: '' }));
  return entries
    .map((entry) => {
      const item = text(entry.item);
      const question = text(entry.question);
      if (!GEN_ISSUE.test(item) || (asks && !question)) return 'not known';
      return linked(item, issue(item).url) + (asks ? ` — ${html(question)}` : '');
    })
    .join(asks ? '<br>' : ', ');
}

// Day and night edges. Reserve focus colours even before those tracks have a lead.
const PALETTE = [
  ['#2563eb', '#80baff'],
  ['#15803d', '#72dc91'],
  ['#9333ea', '#cf99ff'],
  ['#0891b2', '#55dafa'],
  ['#be229e', '#ff91e5'],
  ['#4d7c0f', '#b7df68'],
  ['#4f46be', '#aaa4ff'],
  ['#0f766e', '#53e0c9'],
];

function tints(titles: Map<string, Track>, leads: string[]) {
  const number = (key: string) => Number(key.split('#')[1]);
  const byNumber = (a: string, b: string) => number(a) - number(b) || a.localeCompare(b);
  const focus = [...titles.keys()].filter((key) => titles.get(key)?.focus).sort(byNumber);
  const others = leads.filter((key) => !titles.get(key)?.focus).sort(byNumber);
  const colours = new Map<string, string>();
  for (const [index, track] of [...focus, ...others].entries()) {
    const pair = PALETTE[index];
    if (!pair) break;
    colours.set(track, `--day:${pair[0]};--night:${pair[1]}`);
  }
  return colours;
}

const leadKey = (track: string) => track.replace('#', '-');

/** Use the runs and plan before the board merges work by issue or applies its holder filter. */
function genLeads(
  generator: ReturnType<typeof gen>,
  plan: ReturnType<typeof ledger>,
  now: Date,
  view: URLSearchParams,
) {
  const unknown = (why: string) => ({
    running: 'not known',
    selected: undefined,
    body: `<p class="problem">${html(`Gen's leads are not known. ${why}`)}</p>`,
  });
  if (generator.problem) return unknown(generator.problem);
  const latest = new Map<string, { row: Json; taken: number }>();
  for (const row of generator.rows) {
    if (!text(row.table)) return unknown('The Gen lead record has an unreadable row.');
    if (row.table !== 'lead_run') continue;
    const taken = instant(row.taken);
    if (!GEN_ISSUE.test(text(row.track)) || taken === undefined || taken > now.getTime())
      return unknown('A run lacks a valid track or start time.');
    const track = issue(text(row.track)).key;
    const seen = latest.get(track);
    if (!seen || taken >= seen.taken) latest.set(track, { row, taken });
  }
  const leads = [];
  for (const [track, { row, taken }] of latest) {
    const { state, progress } = leadState(row);
    if (!state) return unknown('A lead has an unknown step.');
    leads.push({ track, row, taken, state, progress });
  }
  leads.sort((a, b) => LEAD_ORDER.indexOf(a.state) - LEAD_ORDER.indexOf(b.state) || a.track.localeCompare(b.track));
  const tracks = leads.map((one) => one.track);
  const colours = tints(plan.titles, tracks);
  const asked = view.get('leads')?.split(',');
  const selected = new Map(
    tracks.filter((track) => !asked || asked.includes(leadKey(track))).map((track) => [track, colours.get(track)]),
  );
  const only = view.get('only') === '1';
  const switchView = new URLSearchParams(view);
  if (only) switchView.delete('only');
  else switchView.set('only', '1');
  const toggle = `<a role="switch" aria-checked="${only}" href="?${html(switchView.toString())}">Show only selected</a>`;
  const items = plan.items && Map.groupBy(plan.items, (row) => text(row.track));
  const body = leads.map(({ track, row, taken, state, progress }) => {
    const title = plan.titles.get(track);
    const name = linked(title?.title ?? track, title?.url || issue(text(row.track)).url);
    const reason = state === 'stopped' ? ` (${text(row.reason) || 'reason not known'})` : '';
    const colour = colours.get(track);
    const next = new URLSearchParams(view);
    const keys = tracks.filter((key) => selected.has(key) !== (key === track)).map(leadKey);
    if (keys.length === tracks.length) next.delete('leads');
    else next.set('leads', keys.join(','));
    const asks = leadIssues(row.needs_person, true);
    return [
      `<section class="lead${colour ? ' tinted' : ''}"${colour ? ` style="${colour}"` : ''}>`,
      `<a class="select" href="?${html(next.toString())}" aria-label="Toggle ${html(title?.title ?? track)}">${selected.has(track) ? 'Selected' : 'Select'}</a>`,
      `<h3>${name}</h3>`,
      `<p>${html(`${state}${reason}, ${progress}, model ${text(row.model) || 'not known'} · ${clock(new Date(taken))}`)}</p>`,
      `<p>Planned: ${leadIssues(row.planned) || 'none'}</p>`,
      topIssues(items && (items.get(track) ?? []), now),
      asks ? `<p><b>Waits for Brian</b><br>${asks}</p>` : '',
      '</section>',
    ].join('');
  });
  return {
    running: String(leads.filter((one) => one.state === 'running').length),
    selected,
    body: toggle + (body.join('') || '<p>No leads.</p>'),
  };
}

type Late = 'slow' | 'very slow' | undefined;
/** Limits are measured on runners' steps, which take minutes; a plan item held by a person runs for days and is not timed. */
const late = (one: Work, now: Date, limit: Limit | undefined): Late => {
  if (!limit || one.since === undefined || one.who === 'Direct') return undefined;
  const minutes = (now.getTime() - one.since) / 60_000;
  return minutes > limit.red ? 'very slow' : minutes > limit.amber ? 'slow' : undefined;
};
const SHADE: Record<NonNullable<Late>, string> = { slow: '#fde9c8', 'very slow': '#fdd8d8' };

/** Waiting in the plan's own order; ended work newest first; open work oldest first, so what has sat longest is on top. */
const placed = (step: Step, all: Work[]): Work[] =>
  step === 'waiting'
    ? [...all].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || (a.since ?? 0) - (b.since ?? 0))
    : ENDED.includes(step)
      ? [...all].sort((a, b) => (b.since ?? 0) - (a.since ?? 0))
      : [...all].sort((a, b) => (a.since ?? Number.POSITIVE_INFINITY) - (b.since ?? Number.POSITIVE_INFINITY));

/** A card: its name opens its path (each move and run, with the issue and pull request linked there); slowness and
 * blocks are said in words. The link is relative to /p/, so a card shown on another page (slice) still opens Work. A
 * card with no issue key links to its issue or pull request. */
function card(one: Work, now: Date, limit: Limit | undefined, track?: string, colour?: string): string {
  const slow = late(one, now, limit);
  const name = one.label.length > 70 ? `${one.label.slice(0, 69)}…` : one.label;
  const link = /#\d+$/.test(one.key)
    ? `<a href="work?${html(new URLSearchParams({ item: one.key }).toString())}">${html(name)}</a>`
    : linked(name, one.step === 'review' && one.pull ? one.pull : one.url);
  const facts = [
    track,
    one.holder && one.holder !== one.who ? `${one.who}, ${one.holder}` : one.who,
    one.since === undefined ? 'time not recorded' : span(now.getTime() - one.since),
    slow,
    one.found ? 'found already done, nothing to change' : undefined,
    one.note,
    one.blocked ? `blocked: ${one.blocked}` : undefined,
  ].filter(Boolean);
  const styles = [slow && `background:${SHADE[slow]}`, colour].filter(Boolean).join(';');
  const style = styles ? ` style="${styles}"` : '';
  return `<div class="card${slow ? ' late' : ''}${colour ? ' tinted' : ''}${one.blocked ? ' blocked' : ''}"${style}>${link}<small>${html(facts.join(' · '))}</small></div>`;
}

type BoardRow = { track: string; name: string; cards: Work[] };

/** Work outside every track comes first; then the tracks by priority, and unranked tracks by name. */
function boardRows(all: Work[], titles: Map<string, Track>, now: Date): BoardRow[] {
  const recent = all.filter(
    (one) =>
      (one.step !== 'landed' || (one.since !== undefined && now.getTime() - one.since <= DAY_MS)) &&
      (one.step !== 'stopped' || (one.since !== undefined && now.getTime() - one.since <= STOPPED_MS)),
  );
  const place = (track: string): number => (track === '' ? -1 : (titles.get(track)?.rank ?? Number.POSITIVE_INFINITY));
  return [...Map.groupBy(recent, (one) => one.track)]
    .map(([track, cards]) => ({ track, cards, name: track ? (titles.get(track)?.title ?? track) : 'Not in a track' }))
    .sort((a, b) => place(a.track) - place(b.track) || a.name.localeCompare(b.name));
}

/** The board: one row per track, one column per step. */
function board(
  shown: BoardRow[],
  now: Date,
  rules: Limits,
  unknown: boolean,
  selected?: Map<string, string | undefined>,
): string {
  if (shown.length === 0)
    return `<p>${unknown ? 'Not known: a record above could not be read, so an empty board proves nothing.' : 'No work on the board.'}</p>`;
  const rows = shown
    .map((row) => {
      const cells = STEPS.map((step) => {
        const here = placed(
          step,
          row.cards.filter((one) => one.step === step),
        );
        const cards = (step === 'waiting' ? here.slice(0, NEXT) : here).map((one) =>
          card(one, now, rules[step], selected && row.track ? row.name : undefined, selected?.get(row.track)),
        );
        const more = step === 'waiting' && here.length > NEXT ? `<small>and ${here.length - NEXT} more</small>` : '';
        return `<td>${here.length ? `<b>${here.length}</b>` : ''}${cards.join('')}${more}</td>`;
      });
      return `<tr><td>${html(row.name)}</td>${cells.join('')}</tr>`;
    })
    .join('');
  return `<div class="board"><table><thead><tr><th>Track</th>${STEPS.map((step) => `<th>${html(COLUMN[step])}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The holder a page view asks for, from its `who` query value; anything else is everyone. */
export const holder = (value: string | null | undefined): Who | undefined =>
  WHO.find((one) => one.toLowerCase() === (value ?? '').toLowerCase());

/** One holder's slice of the board, for its own page; every record problem is said, never shown as an empty board. */
export function slice(found: Read, who: Who, now: Date): string {
  const { work: all, titles, problems, samples } = gather(found, now);
  const rows = boardRows(
    all.filter((one) => one.who === who),
    titles,
    now,
  );
  return `${problems.map((one) => `<p class="problem">${html(one)}</p>`).join('')}${board(rows, now, limits(samples), problems.length > 0)}`;
}

/** Work by holder and track. Keep the selected filters in the query the shell will use to refresh the board. */
export function page(found: Read, now: Date, who?: Who, query = new URLSearchParams()): string {
  const { work: gathered, titles, problems, samples, generator, plan } = gather(found, now);
  const all = who ? gathered.filter((one) => one.who === who) : gathered;
  const rows = boardRows(
    all.map((one) => (GEN_ISSUE.test(one.track) ? { ...one, track: issue(one.track).key } : one)),
    titles,
    now,
  );
  const asked = query.get('track');
  const selected = asked ? rows.find((row) => row.track === asked) : undefined;
  if (selected) query.set('track', selected.track);
  else query.delete('track');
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
  const none = problems.length === SOURCES;
  const count = (value: number): string => (none ? 'not known' : String(value));
  // An explicit empty list selects nobody. A broken link must not look like that choice.
  const keys = query.get('leads');
  const only = query.get('only') === '1';
  const invalid =
    query.getAll('leads').length > 1 ||
    query.getAll('only').length > 1 ||
    (query.has('only') && !only) ||
    (keys !== null && keys !== '' && keys.split(',').some((key) => !/^[\w.-]+-\d+$/.test(key)));
  if (invalid) {
    query.delete('leads');
    query.delete('only');
  }
  const view = (holder?: Who, row?: BoardRow) => {
    const params = new URLSearchParams();
    if (holder) params.set('who', holder.toLowerCase());
    if (row) params.set('track', row.track);
    if (!invalid && keys !== null) params.set('leads', keys);
    if (!invalid && only) params.set('only', '1');
    return params;
  };
  const section = genLeads(generator, plan, now, view(who, selected));
  const filterProblem = invalid
    ? 'Invalid lead selection.'
    : only && !section.selected
      ? 'Selected work is not known.'
      : '';
  const visible = (row: BoardRow) => !only || section.selected?.has(row.track);
  const shown = rows.filter(visible);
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
    : `${who ? `${who}: ` : ''}${open.length} pieces of work in progress or in review; ${landed.length} landed in the last 24 hours.${problems.length ? ` ${problems.length} of ${SOURCES} records could not be read, so these counts leave out their work.` : ''}`;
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
  const trackLink = (label: string, row?: BoardRow): string => {
    if (row?.track === '') return html(label);
    return `<a href="?${html(view(who, row).toString())}"${row === selected ? ' aria-current="true"' : ''}>${html(label)}</a>`;
  };
  const total = shown.reduce((sum, row) => sum + row.cards.length, 0);
  const tracks = [
    trackLink(none ? 'All' : `All (${total})`),
    ...shown.map((row) => trackLink(`${row.name} (${row.cards.length})`, row)),
  ];
  return [
    top(said, 'plain', numbers, { problems }),
    '<p class="note">What every runner and person is working on, by track. Read across a row to see where each issue in a track stands; a card moves right as its work moves on.</p>',
    heading("Gen's leads"),
    section.body,
    heading('Board'),
    `<p class="note">${html(colours)} Blocked work stays in its column and says why. To do shows the next ${NEXT} of each track.</p>`,
    `<p class="note">Show: ${choices.join(' · ')}. Shipru and Gen are the runners; work outside every track comes first under All. Direct is a plan item that no runner holds: a person or a session works it, or it waits. Tracks follow the priority order.</p>`,
    filterProblem
      ? `<p class="problem">${filterProblem} <a href="?">Reset filters</a></p>`
      : `<p class="note">Track: ${tracks.join(' · ')}</p>`,
    asked && !selected ? '<p class="problem">No such track</p>' : '',
    filterProblem
      ? ''
      : board(
          selected ? [selected].filter(visible) : shown,
          now,
          rules,
          problems.length > 0,
          section.selected ?? new Map(),
        ),
  ].join('');
}
