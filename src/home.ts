/**
 * Home: what needs me, is anything broken, who is working. A verdict line, four numbers (trading, money, building,
 * broken parts), then the asks, the runners and one row per page. Every block is read from S3 by its own module;
 * this one only puts them in order and sums them up.
 */
import { asks } from './actions.ts';
import { pct, type Tile, type Tone, tiles, usd, verdict } from './blocks.ts';
import { COSTS } from './costs.ts';
import type { Read as Trading } from './crucible.ts';
import type { Line } from './now.ts';
import { table as running } from './now.ts';
import { html } from './page.ts';
import { PRAXIS } from './praxis.ts';
import { count, products } from './products.ts';
import { type Json, num, object, problem, type Record_, text } from './record.ts';
import type { S3 } from './s3.ts';

export type Money = { total?: Json; generated?: string };
export type Building = { summary?: string; ranAt?: string; status?: string };

export async function money(s3: S3 | undefined): Promise<Money> {
  if (s3 === undefined) return {};
  try {
    const found = object(JSON.parse(await s3.get(COSTS)));
    const rows = Array.isArray(found.rows) ? found.rows.map(object) : [];
    return { total: rows.find((row) => row.line_id === 'total') ?? {}, generated: text(found.generated_utc) };
  } catch {
    return {};
  }
}

export async function building(s3: S3 | undefined): Promise<Building> {
  if (s3 === undefined) return {};
  try {
    const found = object(JSON.parse(await s3.get(PRAXIS)));
    return { summary: text(found.summary), ranAt: text(found.ran_at), status: text(found.status) };
  } catch {
    return {};
  }
}

export type Parts = {
  waiting: Record_;
  lines: Line[];
  components: Record_;
  trading: Trading;
  money: Money;
  building: Building;
};

/** The page as HTML. */
export function page(parts: Parts, now: Date): string {
  const unmet = parts.waiting.rows.filter((row) => text(row.outcome) !== 'MET').length;
  const counted = count(parts.components);
  const broken = counted.reduce((sum, line) => sum + line.bad.length, 0);
  const unknown = counted.reduce((sum, line) => sum + line.unknown.length, 0);
  const session = object(parts.trading.orders?.summary);
  const sent = num(session.n_orders);
  const filled = num(session.n_filled);
  const clean = parts.trading.reconciliations.at(-1)?.clean === true;
  const tradedWell = sent !== undefined && filled === sent && clean;
  const total = parts.money.total ?? {};
  const spent = num(total.mtd_usd);
  const budget = num(total.budget_usd);
  const forecast = num(total.forecast_usd);
  const over = forecast !== undefined && budget !== undefined && forecast > budget;
  // A record that can't be read or is out of date says so: an empty list never reads as nothing to do.
  const asksUnknown = problem(parts.waiting, now, 'list of asks') !== undefined;
  const partsUnknown = problem(parts.components, now, 'table of components') !== undefined;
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
        : 'no component needs someone',
    tradedWell ? 'trading ran and the books agree' : 'trading needs a look',
    spendUnknown ? 'spend is not known' : over ? 'spend is heading over budget' : 'spend is inside budget',
  ];
  const tone: Tone =
    broken || !tradedWell || over ? 'bad' : unmet || asksUnknown || partsUnknown || spendUnknown ? 'unknown' : 'good';
  const numbers: Tile[] = [
    {
      label: 'Last trading day',
      value: sent !== undefined ? `${filled ?? '?'} of ${sent} filled` : 'no record',
      note: `${parts.trading.orders?.trading_day ?? ''}; books ${clean ? 'agree with' : 'differ from'} the broker`,
      tone: tradedWell ? 'good' : 'bad',
    },
    {
      label: 'Spent this month, of the budget',
      value: spent !== undefined && budget ? pct((100 * spent) / budget) : '–',
      note: `${usd(spent)} of ${usd(budget)}; forecast ${usd(forecast)}`,
      tone: spent === undefined ? 'unknown' : over ? 'bad' : 'good',
    },
    {
      label: 'Building today',
      value: parts.building.summary?.match(/^(\d+) items? landed/)?.[1] ?? '–',
      note: 'items landed by Praxis today',
      tone: parts.building.summary ? 'plain' : 'unknown',
    },
    {
      label: 'Components needing someone',
      value: partsUnknown ? '–' : String(broken),
      note: partsUnknown ? 'the components could not be read' : `${unknown} more can't be told yet`,
      tone: partsUnknown ? 'unknown' : broken ? 'bad' : 'good',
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
