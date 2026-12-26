/**
 * Praxis, with Shipru beside it: how much work landed, at what cost, and what stops more landing. Reads Praxis's
 * day record (its rows: one per day, model family, meter, recent run and open alert) and Shipru's.
 */
import { type Cell, type Tile, type Tone, table, top, usd, verdict } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { fresh, type Json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Praxis's day record. */
export const PRAXIS = 'ops/checks/praxis-metrics/latest.json';
/** Items landed a day below this is a day the builder did not earn its keep. */
export const LANDED_FLOOR = 10;
const RUNS = 12;
/** Both records name their own cadence; this is the age limit for one that does not. Home uses the same. */
export const PRAXIS_MAX_MS = 3_600_000;

export type Read = { praxis: Json; shipru: Json; problem?: string };

const json = async (s3: S3, key: string | undefined): Promise<Json> => {
  if (!key) return {};
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
};

export async function read(s3: S3 | undefined, shipru: string | undefined): Promise<Read> {
  if (s3 === undefined) return { praxis: {}, shipru: {}, problem: 'No records bucket is set.' };
  const [praxis, other] = await Promise.all([json(s3, PRAXIS), json(s3, shipru)]);
  return Object.keys(praxis).length
    ? { praxis, shipru: other }
    : { praxis, shipru: other, problem: 'The Praxis record could not be read.' };
}

const rows = (found: Json, kind: string): Json[] => list(found.rows).filter((row) => row.table === kind);
const share = (part: number | undefined, whole: number | undefined): string =>
  part !== undefined && whole ? `${Math.round((100 * part) / whole)}%` : '–';

/**
 * When Praxis's day `day` (YYYY-MM-DD) closes: its sweep day runs from 7 PM Pacific on that date to 7 PM Pacific the
 * next, so a day is labelled by the evening it starts. NaN for a value that is not a date.
 */
export function closes(day: string): number {
  const start = Date.parse(`${day}T00:00:00Z`);
  // Date.parse rolls an impossible date over (02-30 is 03-02): only a date that reads back the same is a date.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== day)
    return Number.NaN;
  // 7 PM Pacific the next day is 02:00 or 03:00 UTC the day after, by daylight time; take the one Pacific calls 19:00.
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
  const at = [2, 3].map((h) => start + (2 * 24 + h) * 3_600_000).find((t) => hour.format(new Date(t)) === '19');
  return at ?? start + (2 * 24 + 3) * 3_600_000;
}

/**
 * Praxis as Praxis and Home both read it: its newest finished day, what landed on it, and one judgement of it (`tone`,
 * with `why` when it is not good). One home, so the two pages give the same day, the same number and the same colour.
 */
export function builderState(found: Read, now: Date) {
  // An old record is not used: its numbers read as not known, with the reason shown.
  const read = fresh(found.praxis, now, PRAXIS_MAX_MS, 'Praxis record', { rows: 'list' });
  const all = rows(read.value, 'day').sort((a, b) => text(a.day).localeCompare(text(b.day)));
  // The day still running is not judged against a whole day's floor: the newest finished day is.
  const dated = all.filter((row) => !Number.isNaN(closes(text(row.day))));
  const undated = all.length - dated.length;
  const days = dated.filter((row) => closes(text(row.day)) <= now.getTime());
  const running = dated.find((row) => closes(text(row.day)) > now.getTime());
  const newest = days.at(-1) ?? {};
  // The newest finished day is old when the day after it has closed too.
  const next = text(newest.day)
    ? new Date(Date.parse(`${text(newest.day)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    : '';
  const behind = days.length > 0 && closes(next) <= now.getTime();
  const alerts = rows(read.value, 'alert');
  const stall = alerts.find((row) => text(row.alert).endsWith('praxis-stalled'));
  const hours = Math.round((num(Number(text(stall?.message).match(/stall_minutes is (\d+)/)?.[1])) ?? 0) / 60);
  const problem = found.problem ?? read.problem;
  const stalled = stall
    ? `Praxis is stalled: work is ready and nothing has landed for ${hours ? `${hours} h` : 'over 3 h'}`
    : undefined;
  // Why the days can't be used as now's, if they can't: the record is unreadable or old, a day row is not a date, or
  // the newest finished day is past. This is judged apart from a stall, so a stall never lets old days through.
  const old =
    problem ??
    (undated
      ? `${undated} of Praxis's day rows ${undated === 1 ? 'is' : 'are'} not a date, so its days are not known`
      : behind
        ? `Praxis's figures are old: its last finished day is ${text(newest.day)}`
        : undefined);
  // Old days are never handed out: every page that shows Praxis's days, counts or sums gets none.
  const current = old ? [] : days;
  const today = current.at(-1) ?? {};
  const landed = num(today.landed);
  const floor =
    old === undefined && landed === undefined
      ? 'Praxis has no finished day with a landed count'
      : landed !== undefined && landed < LANDED_FLOOR
        ? `Praxis landed ${landed} items on ${text(today.day)}, below its floor of ${LANDED_FLOOR}`
        : undefined;
  // An open stall is the first thing a reader must see; not known still outranks the floor.
  const why = [stalled, old].filter(Boolean).join('; ') || floor || undefined;
  const tone: Tone = stalled ? 'bad' : old || landed === undefined ? 'unknown' : landed < LANDED_FLOOR ? 'bad' : 'good';
  return {
    problem,
    tone,
    why,
    record: read.value,
    days: current,
    today,
    day: text(today.day),
    landed,
    behind,
    running: running === undefined ? undefined : { day: text(running.day), landed: num(running.landed) },
    alerts,
    stalled,
  };
}

/**
 * An alert's message as two short cells: what is wrong (its measure and value, without the breakdown) and the first
 * step to take; the whole message opens on a click. Messages read "Praxis: <alert>: <measure> is N (...) (above X).
 * <steps>"; one that doesn't is shown whole.
 */
export function alertSaid(message: string): [Cell, Cell] {
  const whole = message.replace(/ See https:\S+$/, '');
  const body = whole.replace(/^Praxis: [\w:-]+: /, '');
  const [first = '', ...rest] = body.split(/(?<=\.) (?=[A-Z])/);
  const wrong = first.replace(/ \([^)]*\)/g, '').replace(/\.$/, '');
  const step = rest[0] ?? '';
  return [wrong || whole, step ? { text: step.replace(/[;:] .*$/, '.'), more: whole } : ''];
}

export function page(found: Read, components: string, now: Date): string {
  if (found.problem) return verdict(found.problem, 'unknown');
  const state = builderState(found, now);
  const praxisRead = { problem: state.problem };
  const shipruRead = fresh(found.shipru, now, PRAXIS_MAX_MS, 'Shipru record', { rows: 'list' });
  const builder = state.record;
  const other = shipruRead.value;
  const { days, today, landed, alerts, running } = state;
  const weekAgo = days.at(-8);
  const week = days.slice(-7).reduce((sum, row) => sum + (num(row.landed) ?? 0), 0);
  const tone: Tone = state.tone === 'good' && alerts.length ? 'unknown' : state.tone;
  const spent = num(today.cost_usd);
  const said = `${state.why ? `${state.why}. ` : ''}${text(today.day) ? `Last finished day (${text(today.day)})` : 'Last finished day'}: ${landed ?? 'an unknown number of'} items landed (floor ${LANDED_FLOOR})${running?.landed !== undefined ? `, ${running.landed} so far today (closes 7 PM PT)` : ''}; ${num(today.last20_final_pct) ?? '–'}% of the last 20 finished items landed; ${praxisRead.problem ? 'open alerts not known' : alerts.length ? `${alerts.length} alert${alerts.length === 1 ? '' : 's'} open` : 'no alert open'}.`;
  const before = num(weekAgo?.landed);
  const change = landed !== undefined && before !== undefined ? landed - before : undefined;
  const numbers: Tile[] = [
    {
      label: 'Items landed',
      value: landed === undefined ? '–' : String(landed),
      note: `floor ${LANDED_FLOOR}; ${change === undefined ? '' : `${change >= 0 ? '+' : ''}${change} on a week ago; `}${landed === undefined ? '' : `${week} in 7 days`}`,
      tone: state.tone,
    },
    {
      label: 'Of the last 20 finished items, landed',
      value: `${num(today.last20_final_pct) ?? '–'}%`,
      note: `of those 20, ${num(today.last20_first_attempt_pct) ?? '–'}% passed review the first time`,
    },
    {
      label: 'Cost per landed item',
      value: num(today.usd_per_landed) === undefined ? '–' : `$${(num(today.usd_per_landed) ?? 0).toFixed(2)}`,
      note: `${usd(spent)} on paid models today`,
    },
    {
      label: 'Claim to landing, median',
      value:
        num(today.claim_to_landing_p50_s) === undefined
          ? '–'
          : `${Math.round((num(today.claim_to_landing_p50_s) ?? 0) / 60)} min`,
      note: `that day: ${num(today.claims) ?? '–'} items started, ${num(today.needs_fix) ?? '–'} sent back for a fix`,
    },
    {
      label: 'Waiting on a person',
      value: String(num(today.waiting_for_person) ?? '–'),
      note: `oldest ${num(today.waiting_for_person_oldest_h) ?? '–'} h`,
      tone: (num(today.waiting_for_person) ?? 1) > 0 ? 'unknown' : 'plain',
    },
  ];
  const chart = line(
    'Items landed and sent back, by day',
    [
      { name: 'Landed', points: days.map((row) => [text(row.day), num(row.landed) ?? 0]) },
      { name: 'Sent back', points: days.map((row) => [text(row.day), num(row.needs_fix) ?? 0]), colour: '#d97706' },
      { name: 'Floor', points: days.map((row) => [text(row.day), LANDED_FLOOR]), colour: '#9ca3af' },
    ],
    '',
  );
  const meters = new Map(
    rows(builder, 'family')
      .filter((row) => text(row.key).startsWith('meter:'))
      .map((row) => [text(row.family), num(row.used_pct)]),
  );
  const families = table(
    ['Model family', 'Drafts', 'Landed', 'Landed share', 'Cost'],
    rows(builder, 'family')
      .filter((row) => text(row.key).startsWith('family:'))
      .map((row) => ({
        cells: [
          text(row.family),
          String(num(row.drafts) ?? 0),
          String(num(row.landed) ?? 0),
          share(num(row.landed), num(row.drafts)),
          usd(num(row.cost_usd)),
        ],
      })),
    praxisRead.problem ? 'Not known: the Praxis record is not current.' : 'No model drafted today.',
  );
  const meterLine = meters.size
    ? `<p class="note">Budget meters used: ${[...meters].map(([name, used]) => `${html(name)} ${used ?? '–'}%`).join(', ')}.</p>`
    : '';
  const open = table(
    ['Alert', 'What is wrong', 'Next step'],
    alerts.map((row) => ({
      cells: [
        text(row.alert)
          .replace(/^sweep-producer-failure:/, '')
          .replace(/-/g, ' '),
        ...alertSaid(text(row.message)),
      ],
      tone: 'bad' as const,
    })),
    praxisRead.problem ? 'Not known: the Praxis record is not current.' : 'No alert is open.',
  );
  // The latest runs grouped by issue, so an issue tried again and again shows as one row with its count.
  const latest = rows(builder, 'run')
    .sort((a, b) => text(b.ended_at).localeCompare(text(a.ended_at)))
    .slice(0, RUNS);
  const byItem = new Map<string, Json[]>();
  for (const row of latest) byItem.set(text(row.item), [...(byItem.get(text(row.item)) ?? []), row]);
  const runs = table(
    ['Item', 'Runs', 'Outcomes, newest first', 'Why, newest'],
    [...byItem].map(([item, mine]) => ({
      cells: [
        item,
        String(mine.length),
        mine.map((row) => text(row.outcome).replace('_', ' ') || 'running').join(', '),
        text(mine[0]?.reason).split(':')[0] ?? '',
      ],
      tone: mine.some((row) => text(row.outcome) === 'landed') ? ('good' as const) : ('plain' as const),
    })),
    praxisRead.problem ? 'Not known: the Praxis record is not current.' : 'No run recorded.',
  );
  const feed = rows(other, 'feed')[0] ?? {};
  const shipruModels = rows(other, 'model');
  const shipru = `<p>${html(text(other.summary) || 'Shipru’s record could not be read.')}</p>${table(
    ['Model', 'Role', 'Sessions', 'Landed', 'Cost'],
    shipruModels.map((row) => ({
      cells: [
        text(row.model),
        text(row.role),
        String(num(row.sessions) ?? 0),
        String(num(row.landed) ?? 0),
        usd(num(row.usd)),
      ],
    })),
    shipruRead.problem ? 'Not known: the Shipru record is not current.' : 'No Shipru model ran today.',
  )}<p class="note">Landed in the last day: ${num(feed.landed_last_day) ?? '–'}; worker ${html(text(feed.worker) || 'unknown')}.</p>`;
  return [
    top(said, tone, numbers, { problems: [praxisRead.problem, shipruRead.problem] }),
    `<div class="charts">${chart}</div>`,
    `<h2>Open alerts</h2>${open}`,
    `<h2>By model family</h2>${families}${meterLine}`,
    `<h2>Latest ${RUNS} runs, by issue</h2>${runs}`,
    `<h2>Shipru</h2><p>Its models and today's work. How it compares with Praxis on the same issues is on the Compare page.</p>${shipru}`,
    components ? `<h2>Components</h2>${components}` : '',
  ].join('');
}
