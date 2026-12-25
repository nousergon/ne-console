/**
 * Praxis, with Shipru beside it: how much work landed, at what cost, and what stops more landing. Reads Praxis's
 * day record (its rows: one per day, model family, meter, recent run and open alert) and Shipru's.
 */
import { type Cell, dayAge, type Tile, type Tone, table, top, usd, verdict } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { dayBehind, fresh, type Json, list, num, object, text } from './record.ts';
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
 * Praxis as Praxis and Home both read it: its newest day, what landed on it, and whether it is stalled. One home, so
 * the two pages give the same day and the same number.
 */
export function builderState(found: Read, now: Date) {
  // An old record is not used: its numbers read as not known, with the reason shown.
  const read = fresh(found.praxis, now, PRAXIS_MAX_MS, 'Praxis record', { rows: 'list' });
  const all = rows(read.value, 'day').sort((a, b) => text(a.day).localeCompare(text(b.day)));
  // Today's row is a day still running: the floor is a whole day's, so the newest finished day is judged.
  const days = all.filter((row) => text(row.day) < now.toISOString().slice(0, 10));
  const today = days.at(-1) ?? {};
  const alerts = rows(read.value, 'alert');
  const stall = alerts.find((row) => text(row.alert).endsWith('praxis-stalled'));
  const hours = Math.round((num(Number(text(stall?.message).match(/stall_minutes is (\d+)/)?.[1])) ?? 0) / 60);
  return {
    problem: found.problem ?? read.problem,
    record: read.value,
    days,
    today,
    day: text(today.day),
    landed: num(today.landed),
    alerts,
    // An open stall alert is the first thing a reader must see.
    stalled: stall
      ? `Praxis is stalled: work is ready and nothing has landed for ${hours ? `${hours} h` : 'over 3 h'}`
      : undefined,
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
  const { days, today, landed, alerts, stalled } = state;
  const weekAgo = days.at(-8);
  const week = days.slice(-7).reduce((sum, row) => sum + (num(row.landed) ?? 0), 0);
  // A newest day that is missing, not a date or old says nothing about now (record.ts dayBehind).
  const behind = landed !== undefined && dayBehind(text(today.day), now);
  const tone: Tone =
    stalled || (landed !== undefined && landed < LANDED_FLOOR)
      ? 'bad'
      : landed === undefined || behind || alerts.length
        ? 'unknown'
        : 'good';
  const spent = num(today.cost_usd);
  const said = `${stalled ? `${stalled}. ` : ''}${text(today.day) ? `Figures for ${dayAge(text(today.day), now)}` : 'Today'}: ${landed ?? 'an unknown number of'} items landed (floor ${LANDED_FLOOR}), ${num(today.last20_final_pct) ?? '–'}% of the last 20 finished items landed; ${praxisRead.problem ? 'open alerts not known' : alerts.length ? `${alerts.length} alert${alerts.length === 1 ? '' : 's'} open` : 'no alert open'}.`;
  const before = num(weekAgo?.landed);
  const change = landed !== undefined && before !== undefined ? landed - before : undefined;
  const numbers: Tile[] = [
    {
      label: 'Items landed',
      value: landed === undefined ? '–' : String(landed),
      note: `floor ${LANDED_FLOOR}; ${change === undefined ? '' : `${change >= 0 ? '+' : ''}${change} on a week ago; `}${landed === undefined ? '' : `${week} in 7 days`}`,
      tone: landed === undefined ? 'unknown' : landed < LANDED_FLOOR ? 'bad' : 'good',
    },
    {
      label: 'Last 20 finished that landed',
      value: `${num(today.last20_final_pct) ?? '–'}%`,
      note: `${num(today.last20_first_attempt_pct) ?? '–'}% on the first try`,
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
      note: `${num(today.claims) ?? '–'} claims, ${num(today.needs_fix) ?? '–'} sent back`,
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
  const runs = table(
    ['Item', 'Drafted by', 'Outcome', 'Why'],
    rows(builder, 'run')
      .sort((a, b) => text(b.ended_at).localeCompare(text(a.ended_at)))
      .slice(0, RUNS)
      .map((row) => ({
        cells: [
          text(row.item),
          text(row.lane),
          text(row.outcome).replace('_', ' '),
          text(row.reason).split(':')[0] ?? '',
        ],
        tone: text(row.outcome) === 'landed' ? ('good' as const) : ('plain' as const),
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
    `<h2>Latest runs</h2>${runs}`,
    `<h2>Shipru</h2>${shipru}`,
    components ? `<h2>Components</h2>${components}` : '',
  ].join('');
}
