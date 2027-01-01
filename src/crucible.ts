/**
 * The Crucible page: did the latest trading day work, do our books agree with the broker, and how is the strategy
 * doing against the market. Read from the records the trader and the performance tracker write to S3; nothing here
 * touches the database. Every block names its day, and a record that can't be read says so in place of its block.
 */
import { heading, pct, plain, type Tile, type Tone, table, top, usd, worst } from './blocks.ts';
import { line } from './chart.ts';
import { html } from './page.ts';
import { instant, type Json, list, num, object, stale, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Where the records are, relative to their buckets. Layouts, not deployment facts. */
export const KEYS = {
  perf: 'ops/perf/latest.json',
  orders: 'crucible/trader/execution_shortfall/',
  statements: 'crucible/trader/broker_statements/',
  books: 'crucible/trader/order_books/',
  reconciliations: 'crucible/trader/reconciliation/',
  champions: 'crucible/champions/',
  reports: 'crucible/report/',
};
/** The model slots, each with its own champion record. */
const SLOTS: Record<string, string> = { r: 'Research', m: 'Model', s: 'Sizing', u: 'Universe' };
/** A trading record older than this is out of date: a long weekend is four days. */
const TRADING_MAX_MS = 5 * 86_400_000;
/** The latest trading day table is out of date when its newest key is older than this many calendar days. */
const LATEST_DAY_MAX_DAYS = 4;
/** How many days of checks against the broker the page shows. */
const RECONCILIATIONS = 20;
/** The broker-check columns shared by the newest reconciliation and the check history. */
const RECON_COLUMNS = ['Positions matched', 'Cash difference', 'Planted faults caught'];
const reconCells = (one: Json): string[] => {
  const arm = object(one.control_arm);
  return [
    `${num(one.n_matched) ?? '?'} of ${num(one.n_comparable) ?? '?'}`,
    usd(num(one.cash_residual_usd)),
    `${num(arm.n_detected) ?? '?'} of ${num(arm.n_planted) ?? '?'}`,
  ];
};

export type Read = {
  perf?: Json;
  weekly?: { day?: string; record?: Json };
  orders?: Json;
  ordersDay?: string;
  ordersSkipped?: number;
  statement?: { day?: string; record?: Json; skipped: number };
  book?: Json;
  reconciliations: Json[];
  reconciliationDay?: string;
  reconciliationSkipped?: number;
  champions: Json[];
  problems: string[];
};

/** An ISO 8601 calendar day, round-tripped through Date to reject impossible dates. */
function datedDay(key: string, prefix: string, suffix = '.json'): string | undefined {
  if (!key.startsWith(prefix) || !key.endsWith(suffix)) return undefined;
  return calendarDay(key.slice(prefix.length, -suffix.length));
}

function calendarDay(day: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === day ? day : undefined;
}

/**
 * The newest `count` day records under `prefix`, oldest first, with the newest key's day and how many keys were not
 * a real calendar date. A record that can't be read keeps its place, as `{ unread: <its day> }`, so an older record
 * never stands in for it and a run of clean days stops at it.
 */
async function recent(
  s3: S3,
  prefix: string,
  count: number,
): Promise<{ records: Json[]; day?: string; skipped: number; unread: boolean }> {
  const listed = await s3.list(prefix);
  const dated = listed
    .map((item) => ({ key: item.key, day: datedDay(item.key, prefix) }))
    .filter((one): one is { key: string; day: string } => one.day !== undefined)
    .sort((a, b) => a.day.localeCompare(b.day));
  const skipped = listed.length - dated.length;
  const keys = dated.slice(-count);
  const read = await Promise.allSettled(keys.map((one) => s3.get(one.key)));
  let unread = false;
  const records = read.map((one, at) => {
    const day = keys[at]?.day ?? '';
    try {
      if (one.status !== 'fulfilled') throw new Error('unread');
      return object(JSON.parse(one.value));
    } catch {
      if (at === read.length - 1) unread = true;
      return { unread: day, trading_day: day };
    }
  });
  const day = dated.at(-1)?.day;
  return { records, ...(day === undefined ? {} : { day }), skipped, unread };
}

/** Choose the newest folder before reading, so an unreadable report never falls back to an older run. */
async function weeklyReport(trading: S3 | undefined): Promise<Read['weekly']> {
  if (!trading?.folders) return undefined;
  const day = (await trading.folders(KEYS.reports))
    .map((folder) => datedDay(folder, KEYS.reports, '/'))
    .filter((day) => day !== undefined)
    .sort()
    .at(-1);
  if (day === undefined) return {};
  try {
    return { day, record: object(JSON.parse(await trading.get(`${KEYS.reports}${day}/attribution.json`))) };
  } catch {
    return { day };
  }
}

/** Read every record the page shows. `research` holds the performance record, `trading` the trader's. */
export async function read(research: S3 | undefined, trading: S3 | undefined): Promise<Read> {
  const found: Read = { reconciliations: [], champions: [], problems: [] };
  if (research === undefined) found.problems.push('The page has no research record store configured.');
  if (trading === undefined) found.problems.push('The page has no trading record store configured.');
  const [perf, orders, statements, books, reconciliations, champions, weekly] = await Promise.allSettled([
    research === undefined
      ? Promise.reject(new Error('unread'))
      : research.get(KEYS.perf).then((text) => object(JSON.parse(text))),
    trading === undefined ? Promise.reject(new Error('unread')) : recent(trading, KEYS.orders, 1),
    trading === undefined ? Promise.reject(new Error('unread')) : recent(trading, KEYS.statements, 1),
    trading === undefined ? Promise.reject(new Error('unread')) : recent(trading, KEYS.books, 1),
    trading === undefined
      ? Promise.reject(new Error('unread'))
      : recent(trading, KEYS.reconciliations, RECONCILIATIONS),
    trading === undefined
      ? Promise.reject(new Error('unread'))
      : Promise.all(
          Object.keys(SLOTS).map((slot) =>
            trading
              .get(`${KEYS.champions}${slot}/current.json`)
              .then((text) => ({ slot, ...object(JSON.parse(text)) }))
              .catch(() => ({ slot })),
          ),
        ),
    weeklyReport(trading),
  ]);
  if (perf.status === 'fulfilled') found.perf = perf.value;
  else if (research !== undefined) found.problems.push('The performance record could not be read.');
  const usable = (one: Json | undefined): Json | undefined => (one && !one.unread ? one : undefined);
  const latest = orders.status === 'fulfilled' ? orders.value : undefined;
  if (latest?.day !== undefined) found.ordersDay = latest.day;
  if (latest !== undefined) found.ordersSkipped = latest.skipped;
  const session = latest && !latest.unread ? latest.records.at(-1) : undefined;
  if (session) found.orders = session;
  else if (trading !== undefined) found.problems.push('The latest session record could not be read.');
  if (trading !== undefined) {
    const newest = statements.status === 'fulfilled' ? statements.value : undefined;
    found.statement = { skipped: newest?.skipped ?? 0 };
    if (newest?.day !== undefined) found.statement.day = newest.day;
    const record = newest && !newest.unread ? newest.records.at(-1) : undefined;
    if (record) found.statement.record = record;
  }
  const book = usable(books.status === 'fulfilled' ? books.value.records.at(-1) : undefined);
  if (book) found.book = book;
  else if (trading !== undefined) found.problems.push('The latest order book could not be read.');
  if (reconciliations.status === 'fulfilled') {
    found.reconciliations = reconciliations.value.records;
    if (reconciliations.value.day !== undefined) found.reconciliationDay = reconciliations.value.day;
    found.reconciliationSkipped = reconciliations.value.skipped;
  } else if (trading !== undefined) found.problems.push('The checks against the broker could not be read.');
  if (found.reconciliations.at(-1)?.unread)
    found.problems.push(
      `The check against the broker for ${text(found.reconciliations.at(-1)?.unread)} could not be read.`,
    );
  if (champions.status === 'fulfilled') found.champions = champions.value;
  if (weekly.status === 'fulfilled' && weekly.value) found.weekly = weekly.value;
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

/**
 * The day a session traded. The trader files its session record and order book under the data day the book was
 * built from (the session before), and says the traded day inside: `calendar_date` in the session record,
 * `session_date` in the book. A broker check is filed under the day it checks. So the traded day is read from inside
 * the record, never from its file name; a record that doesn't say is a session of unknown day and pairs with nothing.
 */
export const tradedOn = (record: Json | undefined): string =>
  text(record?.calendar_date) || text(record?.session_date) || '';

/** What can't be trusted at `now`: unread records, and records past their age (one rule for every page and Home). */
const oldDay = (value: unknown, now: Date): boolean => {
  const at = Date.parse(`${text(value)}T21:00:00Z`);
  return Number.isNaN(at) || now.getTime() - at > TRADING_MAX_MS;
};

/** Whole calendar days from a key's date to `now`'s UTC date; negative when the key is ahead. */
function calendarDaysBehind(day: string, now: Date): number {
  const [year, month, date] = day.split('-').map(Number);
  const then = Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - then) / 86_400_000);
}

/** The note that counts keys skipped because they are not real calendar dates. */
const skippedNote = (count: number): string =>
  count > 0
    ? `<p class="note">${html(`Skipped ${count} key${count === 1 ? '' : 's'} that ${count === 1 ? 'is' : 'are'} not a real calendar date.`)}</p>`
    : '';

/** The first non-empty text among a break's known field names. */
const pickText = (row: Json, names: string[]): string =>
  names.map((name) => text(row[name])).find((value) => value !== '') ?? '';

/** A break's amount, whether written as a number or as text. */
const pickAmount = (row: Json, names: string[]): string => {
  for (const name of names) {
    const value = row[name];
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'string' && value !== '') return value;
  }
  return '–';
};

function statementProblem(found: Read, now: Date): { reason: string; stale?: boolean } | undefined {
  if (!found.statement) return undefined;
  const { day, record } = found.statement;
  if (!day || !record) return { reason: 'The broker statement could not be read.' };
  const what = `The broker statement for ${day}`;
  if (record.trading_day !== day) return { reason: `${what} names another day.` };
  const positions = record.positions;
  if (
    typeof positions !== 'object' ||
    positions === null ||
    Array.isArray(positions) ||
    !Object.values(positions).every(Number.isFinite)
  )
    return { reason: `${what} has no usable positions.` };
  if (num(record.cash_usd) === undefined) return { reason: `${what} has no cash.` };
  if (calendarDaysBehind(day, now) > LATEST_DAY_MAX_DAYS)
    return { reason: `The newest broker statement is from ${day}.`, stale: true };
  return undefined;
}

export function problemsAt(found: Read, now: Date): string[] {
  const day = (value: unknown, what: string): string | undefined =>
    oldDay(value, now) ? `The ${what} is out of date: its trading day is ${text(value) || 'unknown'}.` : undefined;
  return [
    ...found.problems,
    statementProblem(found, now)?.reason,
    found.perf ? stale(found.perf, now, TRADING_MAX_MS, 'performance record') : undefined,
    found.orders ? day(tradedOn(found.orders), 'latest session record') : undefined,
    found.book ? day(tradedOn(found.book), 'latest order book') : undefined,
    found.reconciliations.length
      ? day(found.reconciliations.at(-1)?.trading_day, 'newest check against the broker')
      : undefined,
    // The books of the latest session are known to agree only once that session has been checked.
    found.orders && text(found.reconciliations.at(-1)?.trading_day) < tradedOn(found.orders)
      ? `The session of ${tradedOn(found.orders) || 'an unknown day'} has not been checked against the broker yet.`
      : found.orders && text(found.reconciliations.at(-1)?.trading_day) > tradedOn(found.orders)
        ? `The broker was checked for ${text(found.reconciliations.at(-1)?.trading_day)}, but no session record for that day can be read.`
        : undefined,
  ].filter((line): line is string => line !== undefined);
}

/**
 * The latest trading day as Crucible and Home both judge it: old trading records are not used, and the books are
 * known to agree only from a readable, current check of a readable, current latest session.
 */
export function lastDay(found: Read, now: Date) {
  const current = (one: Json | undefined): Json | undefined => (one && !oldDay(tradedOn(one), now) ? one : undefined);
  const sessionRecord = current(found.orders);
  const session = object(sessionRecord?.summary);
  const day = tradedOn(sessionRecord);
  const latest = found.reconciliations.at(-1);
  const checked =
    sessionRecord !== undefined &&
    day !== '' &&
    latest !== undefined &&
    !latest.unread &&
    !oldDay(latest.trading_day, now) &&
    // Only a check of this very session counts: a later day's clean check says nothing about this one.
    text(latest.trading_day) === day;
  const sent = num(session.n_orders);
  const filled = num(session.n_filled);
  const clean = checked && latest?.clean === true;
  const trouble = problemsAt(found, now);
  // Judged signal by signal (blocks.ts worst): a current check of this session that disagrees is bad whatever else
  // is stale; a day with no orders and a clean check traded as planned.
  const tone: Tone = worst(
    sent === undefined || filled === undefined ? 'unknown' : filled === sent ? 'good' : 'bad',
    !checked ? 'unknown' : clean ? 'good' : 'bad',
    trouble.length ? 'unknown' : 'good',
  );
  return {
    sessionRecord,
    bookRecord: current(found.book),
    session,
    day,
    sent,
    filled,
    latest,
    checked,
    clean,
    trouble,
    tone,
  };
}

/** New York's date and weekday at a moment, the market's own calendar day. */
const NEW_YORK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  hourCycle: 'h23',
});
const newYork = (at: Date) => {
  const part = (type: string) => NEW_YORK.formatToParts(at).find((one) => one.type === type)?.value ?? '';
  return {
    day: `${part('year')}-${part('month')}-${part('day')}`,
    weekday: part('weekday'),
    hour: Number(part('hour')),
  };
};
/** Books have been written about 9:33 AM ET; from this New York hour on a weekday, a missing book for today is shown. */
const BOOK_DUE_HOUR = 10;

/**
 * Whether today's order book is in: the newest book's own session day against New York's date. On a weekend there is
 * no session. A weekday with no book is not known rather than failed: a market holiday reads the same, and this page
 * keeps no holiday calendar.
 */
/** The Home tile's reading of the order book; Home gives it its label. */
export function todayBook(found: Read, now: Date): Omit<Tile, 'label'> {
  const ny = newYork(now);
  const session = text(found.book?.session_date);
  if (session === ny.day)
    return {
      value: 'in',
      note: `for ${session}, built ${text(found.book?.built_at_et) || 'at an unknown time'}`,
      tone: 'good',
    };
  if (ny.weekday === 'Sat' || ny.weekday === 'Sun')
    return {
      value: 'no session',
      note: `weekend; the newest book is for ${session || 'an unknown day'}`,
      tone: 'plain',
    };
  return {
    value: ny.hour < BOOK_DUE_HOUR ? 'not yet' : 'not in',
    note: `the newest book is for ${session || 'an unknown day'}${ny.hour < BOOK_DUE_HOUR ? '; books have come about 9:35 AM ET' : '; a market holiday also reads this way'}`,
    tone: ny.hour < BOOK_DUE_HOUR ? 'plain' : 'unknown',
  };
}

function weeklyReason(reason: string): string {
  const row = /^worst row: (\w+) \(([^()]+)\)$/.exec(reason);
  const code = row?.[2] ?? reason;
  const why = code === 'N/A-MISSING-INPUT' ? 'an input was missing' : code;
  const metric = row?.[1];
  if (!metric) return why;
  const name =
    metric === 'portfolio_excess_return_s_ratio' ? 'portfolio excess return ratio' : metric.replaceAll('_', ' ');
  return `${why} (${name})`;
}

function weeklyRun(report: Read['weekly'], now: Date): Omit<Tile, 'label'> {
  const unknown = (note: string): Omit<Tile, 'label'> => ({ value: 'Not known', note, tone: 'unknown' });
  if (!report) return unknown('The report folders could not be listed.');
  const { day, record } = report;
  if (!day) return unknown('No dated report folder was found.');
  if (!record) return unknown('The newest attribution.json is missing or could not be read.');
  const generated = instant(record.generated_utc);
  if (generated === undefined || generated > now.getTime()) return unknown('Missing or invalid generated_utc.');

  // A Saturday report counts toward its Sunday noon UTC deadline. The window advances at that deadline.
  const deadline = new Date(now);
  deadline.setUTCDate(deadline.getUTCDate() - deadline.getUTCDay());
  deadline.setUTCHours(12, 0, 0, 0);
  if (deadline > now) deadline.setUTCDate(deadline.getUTCDate() - 7);
  const saturday = new Date(deadline);
  saturday.setUTCDate(saturday.getUTCDate() - 1);
  saturday.setUTCHours(0);
  const grade = text(record.grade).trim();
  const reason = text(record.grade_reason).trim();
  const verified = grade === 'VERIFIED';
  const verdict = grade === 'UNVERIFIED' ? 'not verified' : grade;
  return {
    value: day,
    note: !grade ? 'Grade not known' : verified ? grade : `${verdict}: ${weeklyReason(reason) || 'reason not known'}`,
    tone: generated < saturday.getTime() ? 'bad' : verified ? 'good' : 'unknown',
  };
}

function statementTable(found: Read, now: Date): string {
  if (!found.statement) return '';
  const { day, record, skipped } = found.statement;
  const problem = statementProblem(found, now);
  const usable = !problem || problem.stale;
  return [
    skippedNote(skipped),
    `<h3>${html(`What the broker reports holding for ${day ?? 'an unknown day'}`)}</h3>`,
    problem?.stale ? `<p class="problem">${html(problem.reason)}</p>` : '',
    table(
      ['Symbol', 'Shares'],
      usable ? series(record?.positions).map(([symbol, shares]) => ({ cells: [symbol, String(shares)] })) : [],
      usable ? 'The broker reports no holdings.' : `Not known: ${problem.reason}`,
    ),
    `<p class="note">Cash: ${usable ? html(usd(num(record?.cash_usd))) : 'not known'}</p>`,
  ].join('');
}

/** The page as HTML. `nameLimitPct` is the deployment's single-name limit, from its config; unset shows no limit. */
export function page(found: Read, components: string, now: Date, nameLimitPct?: number): string {
  // An old performance record is not used: its returns read as not known.
  const perf = found.perf && !stale(found.perf, now, TRADING_MAX_MS, 'performance record') ? found.perf : undefined;
  const { bookRecord, session, day, sent, filled, latest, checked, clean, trouble, tone } = lastDay(found, now);
  const inception = object(window(perf, 'inception').cells);
  const mine = num(object(inception.absolute).return_pct);
  const spy = num(object(inception.vs_spy).benchmark_pct);
  const said = [
    day ? `Trading day ${day}: ${filled ?? '?'} of ${sent ?? '?'} orders filled` : 'No trading session record',
    latest
      ? latest.unread
        ? 'the newest check against the broker could not be read'
        : !checked
          ? `the books of ${day || 'the latest session'} have not been checked against the broker yet`
          : clean
            ? 'books agree with the broker'
            : `books differ from the broker on ${text(latest.trading_day)}`
      : 'no check against the broker',
    mine !== undefined
      ? `since inception ${pct(mine, true)}, ${spy === undefined ? 'with the S&P 500 not known' : `${mine < spy ? 'behind' : 'ahead of'} the S&P 500's ${pct(spy, true)}`}`
      : '',
  ].filter(Boolean);
  const risk = object(window(perf, 'inception').risk);
  const mtd = object(window(perf, 'mtd').cells);
  const rows = Array.isArray(bookRecord?.rows) ? (bookRecord.rows as unknown[]).map(object) : [];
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
      value: checked ? String(cleanRun(found.reconciliations)) : '–',
      note: checked ? `of the last ${found.reconciliations.length} checked` : 'the latest session is not checked yet',
      tone: !checked ? 'unknown' : clean ? 'good' : 'bad',
    },
    {
      label: nameLimitPct === undefined ? 'Largest holding' : `Largest holding, limit ${nameLimitPct}%`,
      value: pct(largest),
      note: `${held.length} names held`,
      tone:
        largest === undefined
          ? 'unknown'
          : nameLimitPct === undefined
            ? 'plain'
            : largest <= nameLimitPct
              ? 'good'
              : 'bad',
    },
    {
      label: 'Cost of trading, last session',
      value: shortfall !== undefined ? `${shortfall.toFixed(0)} bps` : '–',
      note: `${usd(num(session.shortfall_usd))} on ${usd(num(session.notional_usd))} traded`,
    },
    { label: 'Weekly run', ...weeklyRun(found.weekly, now) },
  ];
  const growth = object(perf?.growth_pct);
  const labels = object(perf?.benchmark_labels);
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
    line('Below the running peak (%)', [{ name: 'Crucible', points: series(perf?.underwater_pct) }], '%'),
  ].join('');
  const benchmarks = Object.entries(labels);
  const known = !Array.isArray(labels) && benchmarks.length > 0 && benchmarks.every(([, label]) => text(label).trim());
  const windows = known ? list(perf?.windows) : [];
  const returns = table(
    ['Window', 'From', 'Crucible', ...benchmarks.flatMap(([, label]) => [text(label), 'Ahead by']), 'Status'],
    windows.map((one) => {
      const cells = object(one.cells);
      const absolute = object(cells.absolute);
      const value = num(absolute.return_pct);
      return {
        cells: [
          text(one.label),
          text(one.base_date),
          pct(value, true),
          ...benchmarks.flatMap(([key]) => {
            const benchmark = num(object(cells[key]).benchmark_pct);
            const ahead = value !== undefined && benchmark !== undefined ? value - benchmark : undefined;
            return [pct(benchmark, true), points(ahead)];
          }),
          text(absolute.status).replace(/_/g, ' '),
        ],
      };
    }),
    !perf
      ? 'Not known: the performance record is missing or old.'
      : !known
        ? 'Not known: benchmark labels are missing or invalid.'
        : Array.isArray(perf.windows)
          ? 'No windows in the performance record.'
          : 'Not known: performance windows are missing or invalid.',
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
    bookRecord ? 'No target holdings in the latest order book.' : 'Not known: the latest order book is missing or old.',
  );
  const checks = table(
    ['Trading day', 'Books agree', ...RECON_COLUMNS],
    [...found.reconciliations].reverse().map((one) => ({
      cells: [
        text(one.trading_day),
        one.unread ? 'could not be read' : one.clean === true ? 'yes' : 'no',
        ...reconCells(one),
      ],
      tone: one.unread ? 'unknown' : one.clean === true ? 'good' : 'bad',
    })),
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
          plain(short(one.arm_id)) || 'no record',
          text(one.decided_at).slice(0, 10),
          plain(short(evidence.incumbent)),
          num(evidence.mean_diff)?.toFixed(4) ?? '–',
          String(num(evidence.paired_dates) ?? '–'),
          sequence.supported === true ? 'yes' : sequence.supported === false ? 'not yet' : '–',
        ],
        ...(one.arm_id ? {} : { tone: 'unknown' as const }),
      };
    }),
    'No model records.',
  );
  const keyDay = found.ordersDay;
  const skipped = found.ordersSkipped ?? 0;
  const orderList = Array.isArray(found.orders?.orders) ? (found.orders.orders as unknown[]).map(object) : undefined;
  const staleOrders =
    keyDay !== undefined && calendarDaysBehind(keyDay, now) > LATEST_DAY_MAX_DAYS
      ? `The latest trading day table is out of date: its newest record is for ${keyDay}, more than ${LATEST_DAY_MAX_DAYS} calendar days ago.`
      : undefined;
  const recordDay = calendarDay(text(found.orders?.trading_day)) ?? keyDay;
  const orderRows = (orderList ?? []).map((order) => ({ order, orderDay: calendarDay(text(order.trading_day)) }));
  const byDay = Map.groupBy(orderRows, (row) => row.orderDay ?? recordDay);
  if (!byDay.size) byDay.set(recordDay, []);
  const sessionDay = calendarDay(day);
  const orderTables = [...byDay].map(([date, group]) => {
    const note = date && sessionDay && date < sessionDay ? ` (the session record is for ${sessionDay})` : '';
    return (
      `<h3>${html(`Orders sent for ${date ?? 'an unknown day'}${note}`)}</h3>` +
      table(
        [
          'Trading day',
          'Symbol',
          'Side',
          'Shares',
          'Decision price',
          'Fill price',
          'Filled shares',
          'Shortfall vs decision price (bps)',
        ],
        group.map(({ order, orderDay }) => ({
          cells: [
            orderDay ?? 'not known',
            text(order.symbol),
            text(order.side),
            String(num(order.quantity) ?? '–'),
            num(order.decision_price)?.toFixed(2) ?? '–',
            num(order.fill_price)?.toFixed(2) ?? '–',
            String(num(order.filled_quantity) ?? '–'),
            num(order.shortfall_bps)?.toFixed(0) ?? '–',
          ],
          tone: !orderDay
            ? 'unknown'
            : (num(order.filled_quantity) ?? 0) === (num(order.quantity) ?? -1)
              ? 'good'
              : 'bad',
        })),
        keyDay === undefined || found.orders === undefined
          ? 'Not known: the latest trading day record is missing or could not be read.'
          : orderList === undefined
            ? 'Not known: the latest trading day record has no orders list.'
            : `No orders were sent for ${date}.`,
      )
    );
  });
  const reconDay = found.reconciliationDay;
  const reconSkipped = found.reconciliationSkipped ?? 0;
  const reconRecord = found.reconciliations.at(-1);
  const recon = reconDay !== undefined && reconRecord !== undefined && !reconRecord.unread ? reconRecord : undefined;
  const reconDate = reconDay !== undefined && text(recon?.trading_day) === reconDay ? reconDay : 'unknown';
  const reconResult =
    recon === undefined
      ? 'unknown'
      : recon.clean === true
        ? 'matched'
        : recon.clean === false
          ? 'did not match'
          : 'unknown';
  const reconTone: Tone =
    recon === undefined || typeof recon.clean !== 'boolean' ? 'unknown' : recon.clean ? 'good' : 'bad';
  const reconTable = table(
    ['Trading day', 'Result', ...RECON_COLUMNS],
    recon === undefined
      ? []
      : [
          {
            cells: [reconDate, reconResult, ...reconCells(recon)],
            tone: reconTone,
          },
        ],
    reconDay === undefined
      ? 'Not known: the newest reconciliation record is missing or could not be read.'
      : reconRecord?.unread
        ? `Not known: the newest reconciliation record for ${reconDay} could not be read.`
        : 'Not known: the newest reconciliation record could not be read.',
  );
  const discrepancies = recon?.discrepancies;
  const breakList = Array.isArray(discrepancies) ? discrepancies.map(object) : undefined;
  const breaksTable = table(
    ['Instrument', 'Class', 'What did not match', 'Side', 'By how much'],
    (breakList ?? []).map((row) => ({
      cells: [
        pickText(row, ['instrument', 'symbol', 'ticker', 'security', 'name']) || 'unknown',
        pickText(row, ['asset_class', 'class', 'security_class', 'instrument_class', 'category', 'type']) || 'unknown',
        pickText(row, ['field', 'what', 'kind', 'attribute', 'check', 'metric', 'column', 'reason', 'description']) ||
          'unknown',
        pickText(row, ['side', 'source', 'book', 'owner', 'where', 'party']) || 'unknown',
        pickAmount(row, ['difference', 'delta', 'diff', 'amount', 'variance', 'gap']),
      ],
      tone: 'bad' as const,
    })),
    recon === undefined
      ? 'Not known: the newest reconciliation record is missing or could not be read.'
      : breakList === undefined
        ? 'Not known: the reconciliation record has no discrepancies list.'
        : breakList.length > 0
          ? ''
          : recon.clean === true
            ? 'Matched: no breaks in the reconciliation record.'
            : 'No breaks listed, but the record does not confirm a clean reconciliation.',
  );
  const staleRecon =
    reconDay !== undefined && calendarDaysBehind(reconDay, now) > LATEST_DAY_MAX_DAYS
      ? `The latest reconciliation table is out of date: its newest record is for ${reconDay}, more than ${LATEST_DAY_MAX_DAYS} calendar days ago.`
      : undefined;
  const latestDay = [
    heading('The latest trading day'),
    staleOrders ? `<p class="problem">${html(staleOrders)}</p>` : '',
    skippedNote(skipped),
    ...orderTables,
    statementTable(found, now),
    staleRecon ? `<p class="problem">${html(staleRecon)}</p>` : '',
    skippedNote(reconSkipped),
    `<h3>${html(`Did our books match the broker for ${reconDay ?? 'an unknown day'}`)}</h3>`,
    reconTable,
    breaksTable,
  ].join('');
  const problems = trouble.map((problem) => `<p class="problem">${html(problem)}</p>`).join('');
  return [
    problems,
    top(`${said.join('; ')}.`, tone, numbers),
    '<p class="note">Crucible, the trading system: whether the last trading day ran and its records match the broker, returns against the benchmarks, the models in use, holdings and orders. Red means trading needs a look today.</p>',
    latestDay,
    `<div class="charts">${charts}</div>`,
    heading('Models in use, one per slot'),
    models,
    heading('Returns by window'),
    returns,
    heading(`Target holdings, largest first (for ${tradedOn(bookRecord) || 'an unknown day'})`),
    holdings,
    heading('Checks against the broker, newest first'),
    checks,
    components,
  ].join('');
}
