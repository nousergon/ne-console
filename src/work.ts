/**
 * Work: a read-only board of every piece of work in flight, whoever holds it. It reads the issue ledger's plan items,
 * Shipru's issue rows, Praxis' runs and Gen's lead rows on every view, maps each source's own stages onto five
 * columns, and keeps no copy. A source that can't be read is named as not known, never shown as an empty column.
 */
import { cell, heading, type Tile, top } from './blocks.ts';
import { html } from './page.ts';
import { fresh, type Json, json, list, num, standing, text } from './record.ts';
import type { S3 } from './s3.ts';

/** The issue ledger's tracks and their items, written hourly. */
export const LEDGER_ROWS = 'ops/checks/issue-ledger/rows.json';
/** Praxis' latest runs, with each one's item and outcome. */
export const PRAXIS_RUNS = 'ops/checks/praxis-metrics/latest.json';
/** Gen's lead rows: one per run of a lead, keyed on `fire`. */
export const GEN_LEADS = 'ops/checks/gen-leads/latest.json';
/** The ledger runs hourly, Praxis every 30 minutes, Shipru and Gen every few minutes; past these a source is stale. */
const MAX_MS = { ledger: 2 * 3_600_000, praxis: 2 * 3_600_000, runner: 3_600_000 };
const DAY_MS = 86_400_000;
/** Stopped work stays on the board this long: it needs a decision or a new start. */
const STOPPED_MS = 7 * DAY_MS;
/** The records the board reads: the ledger, Shipru, Praxis and Gen. */
const SOURCES = 4;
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
export const WHO = ['Gen', 'Shipru', 'Praxis', 'Direct'] as const;
export type Who = (typeof WHO)[number];
type Timed = 'working' | 'review';
type Limit = { amber: number; red: number; n: number };
export type Limits = Partial<Record<Step, Limit>>;
type Track = { title: string; rank: number | undefined };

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

export type Read = { ledger: Json; shipru: Json; praxis: Json; gen: Json };

export async function read(s3: S3 | undefined, shipru: string | undefined): Promise<Read> {
  if (s3 === undefined) return { ledger: {}, shipru: {}, praxis: {}, gen: {} };
  const [ledger, other, praxis, gen] = await Promise.all([
    json(s3, LEDGER_ROWS),
    json(s3, shipru),
    json(s3, PRAXIS_RUNS),
    json(s3, GEN_LEADS),
  ]);
  return { ledger, shipru: other, praxis, gen };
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
/**
 * Praxis' run outcomes as the step its item is now in. A fix needed or a held run goes back to waiting for a retry. A
 * lost lease stops the run with effects someone must inspect. An outcome this page does not know is shown as stopped
 * and named, never dropped.
 */
const PRAXIS_STEPS: Record<string, Step> = {
  landed: 'landed',
  found_done: 'landed',
  needs_fix: 'waiting',
  setup_hold: 'waiting',
  gate_busy: 'waiting',
  refiled: 'stopped',
  withdrawn: 'stopped',
  lease_lost: 'stopped',
};
const FOUND = new Set(['already_done', 'found_done']);

type Source = { work: Work[]; problem?: string; samples?: Record<Timed, number[]>; tracks?: Map<string, Track> };
const ENDED: Step[] = ['landed', 'stopped'];

function ledger(found: Json, now: Date): Source {
  const read = fresh(found, now, MAX_MS.ledger, "issue ledger's plan", { rows: 'list' });
  if (read.problem) return { work: [], problem: read.problem };
  const rows = list(read.value.rows);
  const tracks = new Map<string, Track>();
  for (const row of rows) {
    if (row.table === 'track') {
      if (typeof row.track !== 'string' || row.track === '')
        return { work: [], problem: "The issue ledger's plan has malformed track data." };
      tracks.set(row.track, { title: text(row.title) || row.track, rank: num(row.rank) });
    } else if (row.table === 'item' && typeof row.track !== 'string') {
      return { work: [], problem: "The issue ledger's plan has malformed track data." };
    }
  }
  return {
    tracks,
    work: rows
      .filter((row) => row.table === 'item')
      .map(standing)
      .flatMap((row): Work[] => {
        const step = LEDGER_STEPS[text(row.state)];
        if (!step) return [];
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

function praxis(found: Json, now: Date): Source {
  const read = fresh(found, now, MAX_MS.praxis, 'Praxis record', { rows: 'list' });
  if (read.problem) return { work: [], problem: read.problem };
  const items = new Map<string, Json[]>();
  for (const run of list(read.value.rows).filter((row) => row.table === 'run' && text(row.item)))
    items.set(text(run.item), [...(items.get(text(run.item)) ?? []), run]);
  return {
    work: [...items.values()].flatMap((runs): Work[] => {
      const sorted = [...runs].sort((a, b) => (at(a.started_at) ?? 0) - (at(b.started_at) ?? 0));
      const last = sorted[sorted.length - 1] ?? {};
      const outcome = text(last.outcome);
      const running = !text(last.ended_at);
      // A run still open is in review once its review has findings recorded; before that it is being drafted.
      const step: Step = running
        ? last.review_findings == null
          ? 'working'
          : 'review'
        : (PRAXIS_STEPS[outcome] ?? 'stopped');
      const named = issue(text(last.item));
      return [
        work({
          who: 'Praxis',
          key: named.key,
          label: named.key,
          url: named.url,
          track: '',
          step,
          since: running ? at(last.started_at) : at(last.ended_at),
          taken: at(sorted[0]?.started_at),
          ended: ENDED.includes(step) ? at(last.ended_at) : undefined,
          note:
            step === 'waiting'
              ? `retry after ${outcome.replace(/_/g, ' ')}`
              : outcome === 'lease_lost'
                ? 'lease lost: check what the run changed'
                : !running && !PRAXIS_STEPS[outcome]
                  ? `ended as ${outcome || 'no outcome'}`
                  : undefined,
          found: FOUND.has(outcome) || undefined,
        }),
      ];
    }),
  };
}

function gen(found: Json, now: Date): Source {
  const read = fresh(found, now, MAX_MS.runner, 'Gen lead record', { rows: 'list' });
  if (read.problem) return { work: [], problem: read.problem };
  return {
    work: list(read.value.rows).flatMap((row): Work[] => {
      const step = STEPS.find((one) => one === text(row.step));
      if (row.table !== 'lead_run' || !step) return [];
      // The item is set once the run opens its pull request; until then the run is known by its fire.
      const named = text(row.item) ? issue(text(row.item)) : { key: text(row.fire), url: undefined };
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
export function gather(
  found: Read,
  now: Date,
): {
  work: Work[];
  problems: string[];
  samples: Record<Timed, number[]>;
  tracks: Map<string, Track> | undefined;
  ledgerItems: Work[];
} {
  const runners = [gen(found.gen, now), shipru(found.shipru, now), praxis(found.praxis, now)];
  const plan = ledger(found.ledger, now);
  // The ledger is the one home of which track an issue belongs to; a runner's own track field is used only when it
  // names one of the plan's tracks, so runner work never makes a row of its own for an issue or a fire.
  const tracks = plan.tracks ?? new Map<string, Track>();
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
      track: trackOf.get(row.key) ?? (tracks.has(row.track) ? row.track : ''),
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
    problems: [...runners, plan].map((source) => source.problem).filter((one): one is string => one !== undefined),
    samples: runners[1]?.samples ?? { working: [], review: [] },
    tracks: plan.tracks,
    ledgerItems: plan.work,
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
function card(one: Work, now: Date, limit: Limit | undefined): string {
  const slow = late(one, now, limit);
  const link = /#\d+$/.test(one.key)
    ? `work?${new URLSearchParams({ item: one.key })}`
    : one.step === 'review' && one.pull
      ? one.pull
      : one.url;
  const name = one.label.length > 70 ? `${one.label.slice(0, 69)}…` : one.label;
  const facts = [
    one.holder && one.holder !== one.who ? `${one.who}, ${one.holder}` : one.who,
    one.since === undefined ? 'time not recorded' : span(now.getTime() - one.since),
    slow,
    one.found ? 'found already done, nothing to change' : undefined,
    one.note,
    one.blocked ? `blocked: ${one.blocked}` : undefined,
  ].filter(Boolean);
  const style = slow ? ` style="background:${SHADE[slow]}"` : '';
  return `<div class="card${one.blocked ? ' blocked' : ''}"${style}>${link?.startsWith('work?') ? `<a href="${html(link)}">${html(name)}</a>` : cell(link ? { text: name, href: link } : name)}<small>${html(facts.join(' · '))}</small></div>`;
}

const trackName = (titles: Map<string, Track>, track: string): string =>
  track ? (titles.get(track)?.title ?? track) : 'Not in a track';
// Work outside every track is what the runners take from the queue, so it comes first; then the tracks in the
// owner's order of priority, and a track with no rank after them by name.
const trackPlace = (titles: Map<string, Track>, track: string): number =>
  track === '' ? -1 : (titles.get(track)?.rank ?? Number.POSITIVE_INFINITY);
const trackOrder =
  (titles: Map<string, Track>) =>
  (a: string, b: string): number =>
    trackPlace(titles, a) - trackPlace(titles, b) || trackName(titles, a).localeCompare(trackName(titles, b));
const onBoard = (all: Work[], now: Date): Work[] =>
  all.filter(
    (one) =>
      (one.step !== 'landed' || (one.since !== undefined && now.getTime() - one.since <= DAY_MS)) &&
      (one.step !== 'stopped' || (one.since !== undefined && now.getTime() - one.since <= STOPPED_MS)),
  );

/** The board: one row per track, one column per step. */
export function board(all: Work[], titles: Map<string, Track>, now: Date, rules: Limits, unknown = false): string {
  const shown = onBoard(all, now);
  if (shown.length === 0)
    return `<p>${unknown ? 'Not known: a record above could not be read, so an empty board proves nothing.' : 'No work on the board.'}</p>`;
  const name = (track: string): string => trackName(titles, track);
  const tracks = [...new Set(shown.map((one) => one.track))].sort(trackOrder(titles));
  const rows = tracks
    .map((track) => {
      const mine = shown.filter((one) => one.track === track);
      const cells = STEPS.map((step) => {
        const here = placed(
          step,
          mine.filter((one) => one.step === step),
        );
        const cards = (step === 'waiting' ? here.slice(0, NEXT) : here).map((one) => card(one, now, rules[step]));
        const more = step === 'waiting' && here.length > NEXT ? `<small>and ${here.length - NEXT} more</small>` : '';
        return `<td>${here.length ? `<b>${here.length}</b>` : ''}${cards.join('')}${more}</td>`;
      });
      return `<tr><td>${html(name(track))}</td>${cells.join('')}</tr>`;
    })
    .join('');
  return `<div class="board"><table><thead><tr><th>Track</th>${STEPS.map((step) => `<th>${html(COLUMN[step])}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The holder a page view asks for, from its `who` query value; anything else is everyone. */
export const holder = (value: string | null | undefined): Who | undefined =>
  WHO.find((one) => one.toLowerCase() === (value ?? '').toLowerCase());

/** One holder's slice of the board, for its own page; every record problem is said, never shown as an empty board. */
export function slice(found: Read, who: Who, now: Date): string {
  const { work: all, problems, samples, tracks } = gather(found, now);
  return `${problems.map((one) => `<p class="problem">${html(one)}</p>`).join('')}${board(
    all.filter((one) => one.who === who),
    tracks ?? new Map(),
    now,
    limits(samples),
    problems.length > 0,
  )}`;
}

/** The Work page: the whole board, or one holder's and one track's part of it when the view asks for them. */
export function page(found: Read, now: Date, who?: Who, track?: string | null): string {
  const gathered = gather(found, now);
  const { problems, samples, ledgerItems } = gathered;
  const all = who ? gathered.work.filter((one) => one.who === who) : gathered.work;
  const rules = limits(samples);
  const known = gathered.tracks ?? new Map<string, Track>();
  const ledgerKnown = gathered.tracks !== undefined;
  const asked = track ?? '';
  // A track is known before the holder and age windows hide its cards; otherwise a valid filter would be called
  // unknown and show every card instead of an empty board.
  const knownKeys = new Set([...known.keys(), ...ledgerItems.map((one) => one.track).filter((one) => one !== '')]);
  const selected = ledgerKnown && asked !== '' && knownKeys.has(asked) ? asked : undefined;
  const unknownTrack = ledgerKnown && asked !== '' && selected === undefined;
  const unverifiedTrack = !ledgerKnown && asked !== '';
  const filtered = unverifiedTrack ? [] : selected ? all.filter((one) => one.track === selected) : all;
  const visible = onBoard(all, now);
  const visibleKeys = new Set(visible.map((one) => one.key));
  const counts = new Map<string, number>();
  const counted = new Set<string>();
  // Count each ledger item once, even when several runner cards share its key; runner-only cards are not counted.
  for (const one of ledgerItems) {
    if (counted.has(one.key) || !visibleKeys.has(one.key)) continue;
    counted.add(one.key);
    counts.set(one.track, (counts.get(one.track) ?? 0) + 1);
  }
  const trackKeys = [...new Set([...visible.map((one) => one.track), ...counts.keys()])]
    .filter((key) => key !== '' || counts.has(key))
    .sort(trackOrder(known));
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
  const numbers: Tile[] = [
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
  const link = (next: { who?: Who | undefined; track?: string | undefined }): string => {
    const params = new URLSearchParams();
    if (next.who) params.set('who', next.who.toLowerCase());
    if (next.track) params.set('track', next.track);
    const search = params.toString();
    return html(search ? `?${search}` : '?');
  };
  const choices = [
    who ? `<a href="${link({ track: selected })}">everyone</a>` : '<b>everyone</b>',
    ...WHO.map((one) =>
      one === who ? `<b>${one}</b>` : `<a href="${link({ who: one, track: selected })}">${one}</a>`,
    ),
  ];
  const trackChoices = [
    selected === undefined ? '<b>All</b>' : `<a href="${link({ who })}">All</a>`,
    ...trackKeys.map((key) => {
      const label = `${trackName(known, key)} (${counts.get(key) ?? 0})`;
      return key === '' ? html(label) : `<a href="${link({ who, track: key })}">${html(label)}</a>`;
    }),
  ];
  const trackNote = unverifiedTrack
    ? 'Not known: the issue ledger could not be read, so the track filter cannot be checked. '
    : unknownTrack
      ? 'No such track. Showing every card. '
      : '';
  return [
    top(said, 'plain', numbers, { problems }),
    '<p class="note">What every runner and person is working on, by track. Read across a row to see where each issue in a track stands; a card moves right as its work moves on.</p>',
    heading('Board'),
    `<p class="note">${html(colours)} Blocked work stays in its column and says why. To do shows the next ${NEXT} of each track.</p>`,
    `<p class="note">Show: ${choices.join(' · ')}. Shipru, Praxis and Gen are the runners; their work outside every track is in the first row. Direct is a plan item that no runner holds: a person or a session works it, or it waits. Tracks follow the priority order.</p>`,
    `<p class="note">${trackNote}Track: ${trackChoices.join(' · ')}</p>`,
    board(filtered, known, now, rules, problems.length > 0 || unverifiedTrack),
  ].join('');
}
