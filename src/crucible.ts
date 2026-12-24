/**
 * The Crucible page: did the latest trading day work, do our books agree with the broker, and how is the strategy
 * doing against the market. Read from the records the trader and the performance tracker write to S3; nothing here
 * touches the database. Every block names its day, and a record that can't be read says so in place of its block.
 */
import { heading, pct, type Tile, type Tone, table, tiles, usd, verdict } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { type Json, num, object, stale, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Where the records are, relative to their buckets. Layouts, not deployment facts. */
export const KEYS = {
  perf: 'ops/perf/latest.json',
  orders: 'crucible/trader/execution_shortfall/',
  books: 'crucible/trader/order_books/',
  reconciliations: 'crucible/trader/reconciliation/',
  champions: 'crucible/champions/',
};
/** The model slots, each with its own champion record. */
const SLOTS: Record<string, string> = { r: 'Research', m: 'Model', s: 'Sizing', u: 'Universe' };
/** A trading record older than this is out of date: a long weekend is four days. */
const TRADING_MAX_MS = 5 * 86_400_000;
/** How many days of checks against the broker the page shows. */
const RECONCILIATIONS = 20;

export type Read = {
  perf?: Json;
  orders?: Json;
  book?: Json;
  reconciliations: Json[];
  champions: Json[];
  problems: string[];
};

async function newest(s3: S3, prefix: string, count: number): Promise<Json[]> {
  const keys = (await s3.list(prefix))
    .map((item) => item.key)
    .filter((key) => /\d{4}-\d{2}-\d{2}\.json$/.test(key))
    .sort()
    .slice(-count);
  const read = await Promise.allSettled(keys.map((key) => s3.get(key)));
  return read.flatMap((one) => {
    if (one.status !== 'fulfilled') return [];
    try {
      return [object(JSON.parse(one.value))];
    } catch {
      return [];
    }
  });
}

/** Read every record the page shows. `research` holds the performance record, `trading` the trader's. */
export async function read(research: S3 | undefined, trading: S3 | undefined): Promise<Read> {
  const found: Read = { reconciliations: [], champions: [], problems: [] };
  if (research === undefined || trading === undefined) {
    found.problems.push('The page has no trading record store configured.');
    return found;
  }
  const [perf, orders, books, reconciliations, champions] = await Promise.allSettled([
    research.get(KEYS.perf).then((text) => object(JSON.parse(text))),
    newest(trading, KEYS.orders, 1),
    newest(trading, KEYS.books, 1),
    newest(trading, KEYS.reconciliations, RECONCILIATIONS),
    Promise.all(
      Object.keys(SLOTS).map((slot) =>
        trading
          .get(`${KEYS.champions}${slot}/current.json`)
          .then((text) => ({ slot, ...object(JSON.parse(text)) }))
          .catch(() => ({ slot })),
      ),
    ),
  ]);
  if (perf.status === 'fulfilled') found.perf = perf.value;
  else found.problems.push('The performance record could not be read.');
  if (orders.status === 'fulfilled' && orders.value[0]) found.orders = orders.value[0];
  else found.problems.push('The latest session record could not be read.');
  if (books.status === 'fulfilled' && books.value[0]) found.book = books.value[0];
  else found.problems.push('The latest order book could not be read.');
  if (reconciliations.status === 'fulfilled') found.reconciliations = reconciliations.value;
  else found.problems.push('The checks against the broker could not be read.');
  if (champions.status === 'fulfilled') found.champions = champions.value;
  return found;
}

/** Clean days against the broker, counted back from the newest. */
function cleanRun(reconciliations: Json[]): number {
  let count = 0;
  for (const one of [...reconciliations].reverse()) {
    if (one.clean !== true) break;
    count += 1;
  }
  return count;
}

function window(perf: Json | undefined, id: string): Json {
  const windows = Array.isArray(perf?.windows) ? (perf.windows as unknown[]) : [];
  return object(windows.map(object).find((one) => one.id === id));
}

/** A difference of two percentages, in points. */
const points = (value: number | undefined): string =>
  value === undefined ? '–' : `${value > 0 ? '+' : ''}${value.toFixed(1)} pts`;
const series = (map: unknown): [string, number][] =>
  Object.entries(object(map))
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    .sort(([a], [b]) => a.localeCompare(b));

/** What can't be trusted at `now`: unread records, and records past their age (one rule for every page and Home). */
export function problemsAt(found: Read, now: Date): string[] {
  const day = (value: unknown, what: string): string | undefined => {
    const at = Date.parse(`${text(value)}T21:00:00Z`);
    return Number.isNaN(at) || now.getTime() - at > TRADING_MAX_MS
      ? `The ${what} is out of date: its trading day is ${text(value) || 'unknown'}.`
      : undefined;
  };
  return [
    ...found.problems,
    found.perf ? stale(found.perf, now, TRADING_MAX_MS, 'performance record') : undefined,
    found.orders ? day(found.orders.trading_day, 'latest session record') : undefined,
    found.book ? day(found.book.trading_day, 'latest order book') : undefined,
    found.reconciliations.length
      ? day(found.reconciliations.at(-1)?.trading_day, 'newest check against the broker')
      : undefined,
  ].filter((line): line is string => line !== undefined);
}

/** The page as HTML. `nameLimitPct` is the deployment's single-name limit, from its config; unset shows no limit. */
export function page(found: Read, components: string, now: Date, nameLimitPct?: number): string {
  const trouble = problemsAt(found, now);
  const session = object(found.orders?.summary);
  const day = text(found.orders?.trading_day);
  const sent = num(session.n_orders);
  const filled = num(session.n_filled);
  const latest = found.reconciliations.at(-1);
  const clean = latest?.clean === true;
  const inception = object(window(found.perf, 'inception').cells);
  const mine = num(object(inception.absolute).return_pct);
  const spy = num(object(inception.vs_spy).benchmark_pct);
  const traded = sent !== undefined && filled !== undefined && sent > 0 && filled === sent;
  const tone: Tone = trouble.length ? 'unknown' : traded && clean ? 'good' : 'bad';
  const said = [
    day ? `Trading day ${day}: ${filled ?? '?'} of ${sent ?? '?'} orders filled` : 'No trading session record',
    latest
      ? clean
        ? 'books agree with the broker'
        : `books differ from the broker on ${text(latest.trading_day)}`
      : 'no check against the broker',
    mine !== undefined ? `since inception ${pct(mine, true)} against the S&P 500's ${pct(spy, true)}` : '',
  ].filter(Boolean);
  const risk = object(window(found.perf, 'inception').risk);
  const mtd = object(window(found.perf, 'mtd').cells);
  const rows = Array.isArray(found.book?.rows) ? (found.book.rows as unknown[]).map(object) : [];
  const held = rows
    .filter((row) => (num(row.target_weight_pct) ?? 0) > 0)
    .sort((a, b) => (num(b.target_weight_pct) ?? 0) - (num(a.target_weight_pct) ?? 0));
  const largest = num(held[0]?.target_weight_pct);
  const shortfall = num(session.shortfall_bps_notional_weighted);
  const numbers: Tile[] = [
    {
      label: 'Since inception, against the S&P 500',
      value: mine !== undefined && spy !== undefined ? points(mine - spy) : '–',
      note: `Crucible ${pct(mine, true)}, S&P 500 ${pct(spy, true)}`,
      tone: mine !== undefined && spy !== undefined ? (mine >= spy ? 'good' : 'bad') : 'unknown',
    },
    {
      label: 'This month, against the S&P 500',
      value: points(num(object(mtd.vs_spy).excess_pct)),
      note: `Crucible ${pct(num(object(mtd.absolute).return_pct), true)}`,
    },
    {
      label: 'Deepest drop from a peak',
      value: pct(num(risk.max_drawdown_pct)),
      note: `Sharpe ${num(risk.sharpe)?.toFixed(2) ?? '–'}, volatility ${pct(num(risk.volatility_ann_pct))} a year`,
    },
    {
      label: 'Clean days against the broker in a row',
      value: String(cleanRun(found.reconciliations)),
      note: `of the last ${found.reconciliations.length} checked`,
      tone: clean ? 'good' : 'bad',
    },
    {
      label: nameLimitPct === undefined ? 'Largest holding' : `Largest holding, limit ${nameLimitPct}%`,
      value: pct(largest),
      note: `${held.length} names held`,
      tone: largest === undefined || nameLimitPct === undefined ? 'plain' : largest <= nameLimitPct ? 'good' : 'bad',
    },
    {
      label: 'Cost of trading, last session',
      value: shortfall !== undefined ? `${shortfall.toFixed(0)} bps` : '–',
      note: `${usd(num(session.shortfall_usd))} on ${usd(num(session.notional_usd))} traded`,
    },
  ];
  const growth = object(found.perf?.growth_pct);
  const labels = object(found.perf?.benchmark_labels);
  const charts = [
    line(
      'Growth since inception (cumulative %); a dashed line marks a new model in its slot',
      [
        { name: 'Crucible', points: series(growth.portfolio) },
        { name: text(labels.vs_spy) || 'S&P 500', points: series(growth.spy) },
        { name: text(labels.vs_qqq) || 'Nasdaq 100', points: series(growth.qqq) },
      ],
      '%',
      found.champions
        .filter((one) => text(one.decided_at))
        .map((one) => ({
          day: text(one.decided_at).slice(0, 10),
          label: `new ${SLOTS[text(one.slot)] ?? text(one.slot)}`,
        })),
    ),
    line('Below the running peak (%)', [{ name: 'Crucible', points: series(found.perf?.underwater_pct) }], '%'),
  ].join('');
  const windows = (Array.isArray(found.perf?.windows) ? (found.perf.windows as unknown[]) : []).map(object);
  const returns = table(
    ['Window', 'From', 'Crucible', 'S&P 500', 'Ahead by', 'Nasdaq 100', 'Status'],
    windows.map((one) => {
      const cells = object(one.cells);
      const status = text(object(cells.absolute).status);
      return {
        cells: [
          text(one.label),
          text(one.base_date),
          pct(num(object(cells.absolute).return_pct), true),
          pct(num(object(cells.vs_spy).benchmark_pct), true),
          pct(num(object(cells.vs_spy).excess_pct), true),
          pct(num(object(cells.vs_qqq).benchmark_pct), true),
          status.replace(/_/g, ' '),
        ],
      };
    }),
    'No windows in the performance record.',
  );
  const orders = (Array.isArray(found.orders?.orders) ? (found.orders.orders as unknown[]) : []).map(object);
  const sessionTable = table(
    ['Symbol', 'Side', 'Shares', 'Filled', 'Fill price', 'Cost (bps)'],
    orders.map((order) => ({
      cells: [
        text(order.symbol),
        text(order.side),
        String(num(order.quantity) ?? ''),
        String(num(order.filled_quantity) ?? ''),
        num(order.fill_price)?.toFixed(2) ?? '',
        num(order.shortfall_bps)?.toFixed(0) ?? '',
      ],
      tone: (num(order.filled_quantity) ?? 0) === (num(order.quantity) ?? -1) ? 'good' : 'bad',
    })),
    'No orders in the latest session.',
  );
  const holdings = table(
    ['Name', 'Sector', 'Target weight', 'Change', 'Action'],
    held.slice(0, 15).map((row) => ({
      cells: [
        text(row.action) === 'cash' ? 'Cash' : text(row.ticker),
        text(row.action) === 'cash' ? '' : text(row.sector_label) || text(row.sector),
        pct(num(row.target_weight_pct)),
        pct(num(row.weight_change_pct), true),
        text(row.action),
      ],
    })),
    'No target holdings in the latest order book.',
  );
  const checks = table(
    ['Trading day', 'Books agree', 'Positions matched', 'Cash difference', 'Planted faults caught'],
    [...found.reconciliations].reverse().map((one) => {
      const arm = object(one.control_arm);
      return {
        cells: [
          text(one.trading_day),
          one.clean === true ? 'yes' : 'no',
          `${num(one.n_matched) ?? '?'} of ${num(one.n_comparable) ?? '?'}`,
          usd(num(one.cash_residual_usd)),
          `${num(arm.n_detected) ?? '?'} of ${num(arm.n_planted) ?? '?'}`,
        ],
        tone: one.clean === true ? 'good' : 'bad',
      };
    }),
    'No checks against the broker yet.',
  );
  const models = table(
    ['Slot', 'In use', 'Since', 'Replaced', 'Mean paired difference', 'Days compared', 'Evidence holds'],
    found.champions.map((one) => {
      const evidence = object(one.evidence);
      const sequence = object(evidence.confidence_sequence);
      const short = (arm: unknown): string => text(arm).split(':').slice(0, 2).join(':');
      return {
        cells: [
          SLOTS[text(one.slot)] ?? text(one.slot),
          short(one.arm_id) || 'no record',
          text(one.decided_at).slice(0, 10),
          short(evidence.incumbent),
          num(evidence.mean_diff)?.toFixed(4) ?? '–',
          String(num(evidence.paired_dates) ?? '–'),
          sequence.supported === true ? 'yes' : sequence.supported === false ? 'not yet' : '–',
        ],
        ...(one.arm_id ? {} : { tone: 'unknown' as const }),
      };
    }),
    'No model records.',
  );
  const problems = trouble.map((problem) => `<p class="problem">${html(problem)}</p>`).join('');
  return [
    problems,
    verdict(`${said.join('; ')}.`, tone),
    tiles(numbers),
    `<div class="charts">${charts}</div>`,
    heading('Models in use, one per slot'),
    models,
    heading('Returns by window'),
    returns,
    heading(`Last session: orders sent and filled (${day || 'unknown day'})`),
    sessionTable,
    heading(`Target holdings, largest first (${text(found.book?.trading_day) || 'unknown day'})`),
    holdings,
    heading('Checks against the broker, newest first'),
    checks,
    heading('Components'),
    components,
  ].join('');
}
