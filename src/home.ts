/**
 * Home: what needs me, is anything broken, who is working. A verdict line, six numbers (trading, money, building, faults,
 * today's order book, model limits), then the asks, the runners and one row per page. Every block is read from S3 by its own module;
 * this one only puts them in order and sums them up.
 */
import { asks, waiting } from './actions.ts';
import { pct, type Tile, type Tone, top, usd } from './blocks.ts';
import { type Read as Costs, LEDGER_MAX_MS } from './costs.ts';
import { lastDay, type Read as Trading, todayBook } from './crucible.ts';
import type { Line } from './now.ts';
import { table as running } from './now.ts';
import { type Read as Overnight, block as overnightBlock, since } from './overnight.ts';
import { html } from './page.ts';
import { builderState, PRAXIS_MAX_MS, type Read as Praxis } from './praxis.ts';
import { count, products } from './products.ts';
import { clock, fresh, list, num, problem, type Record_, text } from './record.ts';
import { night as shipruNightOf } from './shipru.ts';
import { type Meters, tile as usageTile } from './usage.ts';

export type Parts = {
  waiting: Record_;
  lines: Line[];
  components: Record_;
  trading: Trading;
  costs: Costs;
  praxis: Praxis;
  usage: Meters;
  overnight: Overnight;
};

/** Minutes as hours past the first hour: "45 min", "2.5 h". */
const hours = (minutes: number): string => (minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 6) / 10} h`);

/** The page as HTML. */
export function page(parts: Parts, now: Date): string {
  // A record that can't be read or is out of date says so: an empty list never reads as nothing to do, and an old
  // list's rows are not counted as current.
  const asksUnknown = problem(parts.waiting, now, 'list of asks') !== undefined;
  const partsUnknown = problem(parts.components, now, 'table of components') !== undefined;
  const unmet = asksUnknown ? 0 : waiting(parts.waiting.rows, now);
  const counted = partsUnknown ? [] : count(parts.components);
  const broken = counted.reduce((sum, line) => sum + line.bad.length, 0);
  // Components judged by one check share one fault: the number counts the failing checks, so one fault is not counted
  // once per component it touches.
  const faults = new Set(counted.flatMap((line) => line.checks)).size;
  const shared = broken > faults ? ` across ${broken} jobs` : '';
  const unknown = counted.reduce((sum, line) => sum + line.unknown.length, 0);
  // The same records and the same rules as the Crucible, Costs and Praxis pages.
  const { day, sent, filled, checked, clean, trouble: tradingTrouble, tone: tradingTone } = lastDay(parts.trading, now);
  const tradedWell = tradingTone === 'good';
  const ledger = fresh(parts.costs.ledger, now, LEDGER_MAX_MS, 'cost ledger', { rows: 'list' });
  // The same day, count and stall rule as the Praxis page.
  const builder = builderState(parts.praxis, now);
  // Shipru's night from its own record while it is current; Praxis's beside it only while Praxis's record is current,
  // so the tile changes over by itself when Praxis stops writing.
  const shipru = fresh(parts.praxis.shipru, now, PRAXIS_MAX_MS, 'Shipru record', { rows: 'list' });
  const from = since(now);
  const shipruNight = shipru.problem ? undefined : shipruNightOf(shipru.value, from, now);
  const praxisOn = builder.problem === undefined;
  const total = list(ledger.value.rows).find((row) => row.line_id === 'total') ?? {};
  const spent = num(total.mtd_usd);
  const budget = num(total.budget_usd);
  const forecast = num(total.forecast_usd);
  const over = forecast !== undefined && budget !== undefined && forecast > budget;
  const spendUnknown = spent === undefined || forecast === undefined || budget === undefined;
  const linesOver = list(ledger.value.rows).filter(
    (row) => row.line_id !== 'total' && ['Over budget now', 'Going over'].includes(text(row.verdict)),
  ).length;
  const said = [
    ...(praxisOn && builder.stalled ? [builder.stalled] : []),
    asksUnknown
      ? 'the asks could not be read'
      : unmet === 1
        ? '1 ask waits for you'
        : unmet
          ? `${unmet} asks wait for you`
          : 'nothing waits for you',
    partsUnknown
      ? 'the table of jobs could not be read'
      : broken
        ? `${faults} fault${faults === 1 ? '' : 's'} need someone${shared}`
        : unknown
          ? `no job is known to be failing, but ${unknown} have no reading yet`
          : 'no job is failing',
    tradedWell
      ? 'trading ran and the books agree'
      : checked && !clean
        ? `the books differ from the broker on ${day}`
        : tradingTone === 'bad'
          ? 'trading needs a look'
          : 'the trading records are missing or old',
    spendUnknown
      ? 'spend is not known'
      : `the month is heading for ${usd(forecast)} of ${usd(budget)}${over ? ', over budget' : ''}${linesOver ? ` with ${linesOver} line${linesOver === 1 ? '' : 's'} over or going over` : ''}`,
  ];
  const tradingUnknown = tradingTone === 'unknown';
  const tone: Tone =
    broken || tradingTone === 'bad' || over || (praxisOn && builder.tone === 'bad')
      ? 'bad'
      : unmet || asksUnknown || partsUnknown || unknown || spendUnknown || tradingUnknown || shipruNight === undefined
        ? 'unknown'
        : 'good';
  const usage = usageTile(parts.usage, now);
  const night = overnightBlock(parts.overnight, now);
  const numbers: Tile[] = [
    {
      label: 'Last trading day',
      value: day && sent !== undefined ? `${filled ?? '?'} of ${sent} filled` : 'not known',
      note: tradingTrouble.length
        ? tradingTrouble.join(' ')
        : `${day}; books ${clean ? 'agree with' : 'differ from'} the broker`,
      tone: tradingTone,
    },
    {
      label: 'Spent this month, of the budget',
      value: spent !== undefined && budget ? pct((100 * spent) / budget) : '–',
      note: `${usd(spent)} of ${usd(budget)}; forecast ${usd(forecast)}`,
      tone:
        spendUnknown || spent === undefined
          ? 'unknown'
          : over || (budget !== undefined && spent > budget)
            ? 'bad'
            : 'good',
    },
    {
      label: `Landed since ${clock(new Date(from))}`,
      value:
        shipruNight === undefined ? '–' : String(shipruNight.landed + (praxisOn ? (builder.running?.landed ?? 0) : 0)),
      note: [
        shipruNight === undefined ? 'Shipru not known' : `Shipru ${shipruNight.landed}`,
        ...(praxisOn ? [`Praxis ${builder.running?.landed ?? 'not known'}`] : []),
        shipruNight === undefined
          ? undefined
          : shipruNight.idle
            ? `Shipru idle ${hours(shipruNight.idle.minutes)} at most, from ${clock(new Date(shipruNight.idle.from))}`
            : 'Shipru never idle 30 min',
        shipruNight === undefined
          ? undefined
          : shipruNight.reviews
            ? `${shipruNight.reviews} in review, the oldest ${hours(shipruNight.oldestMinutes ?? 0)}`
            : 'none in review',
      ]
        .filter(Boolean)
        .join('; '),
      // A Shipru night that is not known makes the tile not known; a current Praxis stall makes it bad.
      tone: praxisOn && builder.tone === 'bad' ? 'bad' : shipruNight === undefined ? 'unknown' : 'plain',
    },
    {
      label: 'Faults needing someone',
      value: partsUnknown ? '–' : String(faults),
      note: partsUnknown
        ? 'the table of jobs could not be read'
        : `${broken > faults ? `${broken} jobs; ` : ''}${unknown} more jobs with no reading yet`,
      tone: partsUnknown || (!broken && unknown) ? 'unknown' : broken ? 'bad' : 'good',
    },
    { label: "Today's order book", ...todayBook(parts.trading, now) },
    usage,
  ];
  const part = (title: string, body: string): string => `<h2>${html(title)}</h2>${body}`;
  return [
    top(`${said.join('; ')}.`, tone, numbers, { problems: [...usage.problems, shipru.problem, ...night.problems] }),
    '<p class="note">What needs you, what broke since last night, and which runners are working. Each block says when its record was last checked; a block whose record is late turns red and says so, so nothing old passes for current.</p>',
    part('Waiting on you', asks(parts.waiting, now)),
    part('Overnight', night.html),
    part(
      'Runners working now',
      `<p class="note">One row per runner, the programs that take issues and do the work (Praxis, Shipru, Codex and the others), and what each is on now. It lists runners, not issues; the Work page lists the issues.</p>${running(parts.lines, now)}`,
    ),
    part(
      "Each page's jobs",
      `<p class="note">For each page, how many of the jobs behind it are working, failing, or have no reading yet. A red row has a failing job; its page says what to do next.</p>${products(parts.components, now)}`,
    ),
  ].join('');
}
