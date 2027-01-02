/**
 * The new Crucible beside today's engine: whether its evening run builds the same book, how its own book does, and its last live day.
 * A section of the Crucible page. The engine trades nothing, so nothing here sets the page's verdict.
 */
import { heading, problems, type Tile, table, tiles, usd } from './blocks.ts';
import { html } from './page.ts';
import { dollars as price } from './price.ts';
import { DAILY_MAX_MS, fresh, type Json, json, list, missing, num, text, time } from './record.ts';
import type { S3 } from './s3.ts';

export const KEYS = {
  evening: 'ops/checks/ne-crucible-evening/rows.json',
  scores: 'ops/checks/ne-crucible-scores/latest.json',
  live: 'ops/checks/ne-crucible-live/latest.json',
};
/** The newest trading days the evening comparison is judged over. */
export const DAYS = 20;

export type Read = { evening: Json; scores: Json; live: Json };

export async function read(s3: S3 | undefined): Promise<Read> {
  const [evening, scores, live] = await Promise.all([
    json(s3, KEYS.evening),
    json(s3, KEYS.scores),
    json(s3, KEYS.live),
  ]);
  return { evening, scores, live };
}

const NOT_KNOWN = 'not known';
/** A part of 1 as a percent to two places, so 0.0123 is 1.23%; a missing figure is not known, never 0. */
const part = (value: unknown): string => {
  const found = num(value);
  return found === undefined ? NOT_KNOWN : `${(found * 100).toFixed(2)}%`;
};
const dollars = (value: unknown): string => (num(value) === undefined ? NOT_KNOWN : usd(num(value)));
const count = (value: unknown): string => (num(value) === undefined ? NOT_KNOWN : String(num(value)));

type Day = { day: string; differ: string[]; reasons: string[]; since: string[] };

/**
 * One line per trading day, newest first. For each day and step the evening's own run counts; a row with `rerun_of`
 * only says what a later run found, so a rerun never hides a difference.
 */
function days(rows: Json[]): Day[] {
  const byDay = new Map<string, Map<string, { own?: Json; again?: Json }>>();
  for (const row of rows) {
    const day = text(row.day);
    const step = text(row.step);
    if (!day || !step) continue;
    const steps = byDay.get(day) ?? new Map<string, { own?: Json; again?: Json }>();
    byDay.set(day, steps);
    const seen = steps.get(step) ?? {};
    if (row.rerun_of !== undefined && row.rerun_of !== null) seen.again = row;
    else seen.own ??= row;
    steps.set(step, seen);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, steps]) => {
      const found: Day = { day, differ: [], reasons: [], since: [] };
      for (const [step, { own, again }] of steps) {
        const counted = own ?? again;
        if (num(counted?.same) === 1) continue;
        found.differ.push(step);
        const reason = text(counted?.reason);
        if (reason) found.reasons.push(reason);
        if (own && again)
          found.since.push(`${step}: run again since, ${num(again.same) === 1 ? 'the same' : 'still different'}`);
      }
      return found;
    });
}

function evening(found: Json, now: Date): string {
  const { value, problem } = fresh(found, now, DAILY_MAX_MS, 'evening comparison', { rows: 'list' });
  if (problem) return `<p class="problem">${html(problem)}</p>`;
  const newest = days(list(value.rows)).slice(0, DAYS);
  const inRow = newest.findIndex((day) => day.differ.length > 0);
  const differ = newest.filter((day) => day.differ.length > 0);
  return [
    `<p>Every step the same on the newest ${inRow === -1 ? newest.length : inRow} of ${DAYS} days in a row.</p>`,
    table(
      ['Day', 'Steps that differ', 'Reason', 'Later'],
      differ.map((day) => ({
        cells: [day.day, day.differ.join(', '), day.reasons.join('; ') || NOT_KNOWN, day.since.join('; ')],
      })),
      `No day among the newest ${DAYS} had a difference.`,
    ),
  ].join('');
}

function book(found: Json, now: Date): string {
  const { value, problem } = fresh(found, now, DAILY_MAX_MS, 'record of its book', { rows: 'list' });
  if (problem) return `<p class="problem">${html(problem)}</p>`;
  const rows = list(value.rows);
  const newest = rows
    .filter((row) => text(row.day) && row.stock === undefined && row.sector === undefined && row.worth !== undefined)
    .sort((a, b) => (text(a.day) < text(b.day) ? 1 : -1))[0];
  if (newest === undefined) return `<p class="problem">${html('The record of its book has no day with a worth.')}</p>`;
  const day = text(newest.day);
  const numbers: Tile[] = [
    { label: 'Its book is worth', value: dollars(newest.worth), note: `after ${day}` },
    { label: 'Its book since the start', value: part(newest.total), note: 'beside the market' },
    { label: 'The market since the start', value: part(newest.market_total), note: 'the benchmark' },
    { label: 'Ahead of the market, per year', value: part(newest.alpha_yearly), note: 'fitted beside the market' },
    { label: 'Its deepest fall from a peak', value: part(newest.deepest_fall), note: 'since the start' },
    { label: 'Stocks it holds', value: count(newest.holdings), note: `after ${day}` },
  ];
  const named = rows.filter((row) => text(row.day) === day && text(row.stock));
  const stocks = named
    .filter((row) => num(row.made_so_far) !== undefined)
    .sort((a, b) => (num(b.made_so_far) ?? 0) - (num(a.made_so_far) ?? 0));
  const made = (some: Json[]) => some.map((row) => ({ cells: [text(row.stock), dollars(row.made_so_far)] }));
  // A stock the record names without what it made so far is not known, never left out as if it were not held.
  const unknown = named.length - stocks.length;
  const stockTables =
    named.length === 0
      ? [`<p>${html('The record names no stock for that day.')}</p>`]
      : [
          ...(unknown
            ? [
                `<p class="problem">${html(`What ${unknown} of its ${named.length} stocks made so far is not known.`)}</p>`,
              ]
            : []),
          heading(`Its five stocks that made the most so far (${day})`),
          table(['Stock', 'Made so far'], made(stocks.slice(0, 5)), NOT_KNOWN),
          heading(`Its five stocks that made the least so far (${day})`),
          table(['Stock', 'Made so far'], made(stocks.slice(-5).reverse()), NOT_KNOWN),
        ];
  const sectors = rows
    .filter((row) => text(row.day) === day && text(row.sector))
    .sort((a, b) => (num(b.weight) ?? 0) - (num(a.weight) ?? 0));
  return [
    tiles(numbers),
    ...stockTables,
    heading(`Its weight by sector, largest first (${day})`),
    table(
      ['Sector', 'Weight'],
      sectors.map((row) => ({ cells: [text(row.sector), part(row.weight)] })),
      'The record names no sector for that day.',
    ),
  ].join('');
}

function prices(value: unknown): string {
  const bps = num(value);
  if (bps === undefined) return NOT_KNOWN;
  if (bps === 0) return 'the same';
  return `${bps > 0 ? 'better' : 'worse'} by ${(Math.abs(bps) / 100).toFixed(2)}%`;
}

function order(shares: unknown, amount: unknown) {
  if (shares === undefined && amount === undefined) return { shares: 'none', price: 'none' };
  const value = num(amount);
  return { shares: count(shares), price: value === undefined ? NOT_KNOWN : price(value) };
}

function orderTable(rows: Json[], day: string): string {
  const orders = rows
    .filter((row) => text(row.stock) && (!day || row.day === day))
    .sort((a, b) => text(a.stock).localeCompare(text(b.stock)) || text(a.side).localeCompare(text(b.side)));
  if (!orders.length) return '';
  return table(
    ['Stock', 'Direction', 'Shares (new)', "Shares (today's trader)", 'Price (new)', "Price (today's trader)"],
    orders.map((row) => {
      const next = order(row.new_shares, row.new_price);
      const today = order(row.today_shares, row.today_price);
      const side = row.side === 'buy' || row.side === 'sell' ? row.side : NOT_KNOWN;
      return { cells: [text(row.stock), side, next.shares, today.shares, next.price, today.price] };
    }),
    NOT_KNOWN,
  );
}

function live(found: Json, now: Date): string {
  const { value, problem } = fresh(found, now, DAILY_MAX_MS, 'last live day', {
    rows: 'list',
    summary: 'string',
    findings: 'list',
  });
  if (problem) return problems([problem]);
  const lines = list(value.findings).map(
    (finding) =>
      missing(finding, { key: 'string', detail: 'string' }, 'live finding') ??
      `${text(finding.key)}: ${text(finding.detail)}`,
  );
  const summary = `<p>${html(text(value.summary))}</p>${problems(lines)}`;
  const rows = list(value.rows);
  if (!rows.length) return summary;
  const newest = rows
    .filter((row) => row.stock === undefined && time(row.day)?.toISOString().slice(0, 10) === text(row.day))
    .sort((a, b) => text(b.day).localeCompare(text(a.day)))[0];
  const orders = orderTable(rows, text(newest?.day));
  if (!newest) return summary + problems(['The live record has no day row.']) + orders;
  const today = num(newest.today_orders);
  const comparison =
    today === undefined
      ? "today's trader left no record"
      : `today's trader ${today}, ${count(newest.orders_in_both)} in the same stock and direction`;
  return [
    summary,
    `<p>${html(`${count(newest.orders)} orders, ${comparison}`)}</p>`,
    tiles([
      { label: "Shares off from today's trader", value: count(newest.shares_off) },
      { label: "Prices against today's trader", value: prices(newest.better_bps) },
    ]),
    orders,
  ].join('');
}

/** Each record is judged on its own so the others still show when one is missing or old. */
export function section(found: Read, now: Date): string {
  return [
    heading("The new Crucible, beside today's"),
    evening(found.evening, now),
    book(found.scores, now),
    heading('The last live day'),
    live(found.live, now),
  ].join('');
}
