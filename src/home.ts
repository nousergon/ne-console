/**
 * Home: what needs me, is anything broken, who is working. A verdict line, four numbers (trading, money, building,
 * broken parts), then the asks, the runners and one row per page. Every block is read from S3 by its own module;
 * this one only puts them in order and sums them up.
 */
import { asks } from './actions.ts';
import { pct, type Tile, type Tone, tiles, usd, verdict } from './blocks.ts';
import { type Read as Costs, LEDGER_MAX_MS } from './costs.ts';
import { problemsAt, type Read as Trading } from './crucible.ts';
import type { Line } from './now.ts';
import { table as running } from './now.ts';
import { html } from './page.ts';
import { PRAXIS_MAX_MS, type Read as Praxis } from './praxis.ts';
import { count, products } from './products.ts';
import { fresh, list, num, object, problem, type Record_, text } from './record.ts';

export type Parts = {
  waiting: Record_;
  lines: Line[];
  components: Record_;
  trading: Trading;
  costs: Costs;
  praxis: Praxis;
};

/** The page as HTML. */
export function page(parts: Parts, now: Date): string {
  // A record that can't be read or is out of date says so: an empty list never reads as nothing to do, and an old
  // list's rows are not counted as current.
  const asksUnknown = problem(parts.waiting, now, 'list of asks') !== undefined;
  const partsUnknown = problem(parts.components, now, 'table of components') !== undefined;
  const unmet = asksUnknown ? 0 : parts.waiting.rows.filter((row) => text(row.outcome) !== 'MET').length;
  const counted = partsUnknown ? [] : count(parts.components);
  const broken = counted.reduce((sum, line) => sum + line.bad.length, 0);
  const unknown = counted.reduce((sum, line) => sum + line.unknown.length, 0);
  const session = object(parts.trading.orders?.summary);
  const sent = num(session.n_orders);
  const filled = num(session.n_filled);
  const clean = parts.trading.reconciliations.at(-1)?.clean === true;
  // The same records and the same age rule as the Crucible, Costs and Praxis pages.
  const tradingTrouble = problemsAt(parts.trading, now);
  const tradedWell = tradingTrouble.length === 0 && sent !== undefined && filled === sent && clean;
  const ledger = fresh(parts.costs.ledger, now, LEDGER_MAX_MS, 'cost ledger', { rows: 'list' });
  const praxis = fresh(parts.praxis.praxis, now, PRAXIS_MAX_MS, 'Praxis record', { summary: 'string' });
  const praxisStale = parts.praxis.problem ?? praxis.problem;
  const total = list(ledger.value.rows).find((row) => row.line_id === 'total') ?? {};
  const building = praxisStale ? '' : text(praxis.value.summary);
  const spent = num(total.mtd_usd);
  const budget = num(total.budget_usd);
  const forecast = num(total.forecast_usd);
  const over = forecast !== undefined && budget !== undefined && forecast > budget;
  const spendUnknown = forecast === undefined || budget === undefined;
  const said = [
    asksUnknown
      ? 'the asks could not be read'
      : unmet === 1
        ? '1 ask waits for you'
        : unmet
          ? `${unmet} asks wait for you`
          : 'nothing waits for you',
    partsUnknown
      ? 'the components could not be read'
      : broken
        ? `${broken} component${broken === 1 ? '' : 's'} need someone`
        : unknown
          ? `no component is known to need someone, but ${unknown} can't be told`
          : 'no component needs someone',
    tradedWell
      ? 'trading ran and the books agree'
      : tradingTrouble.length
        ? 'the trading records are missing or old'
        : 'trading needs a look',
    spendUnknown ? 'spend is not known' : over ? 'spend is heading over budget' : 'spend is inside budget',
  ];
  const tradingUnknown = tradingTrouble.length > 0;
  const tone: Tone =
    broken || (!tradedWell && !tradingUnknown) || over
      ? 'bad'
      : unmet || asksUnknown || partsUnknown || unknown || spendUnknown || tradingUnknown
        ? 'unknown'
        : 'good';
  const numbers: Tile[] = [
    {
      label: 'Last trading day',
      value: sent !== undefined ? `${filled ?? '?'} of ${sent} filled` : 'no record',
      note:
        tradingTrouble[0] ??
        `${parts.trading.orders?.trading_day ?? ''}; books ${clean ? 'agree with' : 'differ from'} the broker`,
      tone: tradingUnknown ? 'unknown' : tradedWell ? 'good' : 'bad',
    },
    {
      label: 'Spent this month, of the budget',
      value: spent !== undefined && budget ? pct((100 * spent) / budget) : '–',
      note: `${usd(spent)} of ${usd(budget)}; forecast ${usd(forecast)}`,
      tone: spendUnknown || spent === undefined ? 'unknown' : over ? 'bad' : 'good',
    },
    {
      label: 'Building today',
      value: building.match(/^(\d+) items? landed/)?.[1] ?? '–',
      note: praxisStale ?? 'items landed by Praxis today',
      tone: building ? 'plain' : 'unknown',
    },
    {
      label: 'Components needing someone',
      value: partsUnknown ? '–' : String(broken),
      note: partsUnknown ? 'the components could not be read' : `${unknown} more can't be told yet`,
      tone: partsUnknown || (!broken && unknown) ? 'unknown' : broken ? 'bad' : 'good',
    },
  ];
  const part = (title: string, body: string): string => `<h2>${html(title)}</h2>${body}`;
  return [
    verdict(`${said.join('; ')}.`, tone),
    tiles(numbers),
    part('Waiting on you', asks(parts.waiting, now)),
    part('Working now', running(parts.lines, now)),
    part('Each page', products(parts.components, now)),
  ].join('');
}
