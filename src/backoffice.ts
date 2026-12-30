/** Back office: the trader's waiting queue and recent decisions. */
import { heading, table, verdict } from './blocks.ts';
import { html } from './page.ts';
import { clock, instant, type Json, json, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

export const WAITING = 'crucible/trader/exception_scores/current.json';
export const DECISIONS = 'crucible/trader/exception_decisions/';
const LIMIT = 200;
const MAX_AGE_DAYS = 2;

type Waiting = { made: number; queue: Json[] } | { problem: string };
const isItem = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

async function readWaiting(s3: S3 | undefined): Promise<Waiting> {
  const found = await json(s3, WAITING);
  const fail = (why: string): Waiting => ({ problem: `What waits is not known: ${why}.` });
  const { queue } = found;
  if (!Object.keys(found).length) return fail('the waiting record could not be read');
  if (!Array.isArray(queue) || !queue.every(isItem)) return fail('the record has no valid queue');
  const made = instant(found.generated_at);
  if (made === undefined) return fail('the record has no valid generation time');
  return { made, queue };
}

async function readDecisions(s3: S3 | undefined) {
  if (!s3) return undefined;
  const listed = await s3.list(DECISIONS).catch(() => undefined);
  if (!listed) return undefined;
  const keys = listed
    .map(({ key }) => key)
    .filter((key) => {
      if (!key.startsWith(DECISIONS)) return false;
      const day = /^([^/]+)\/[^/]+\.json$/.exec(key.slice(DECISIONS.length))?.[1];
      return instant(`${day}T00:00:00Z`) !== undefined;
    })
    .sort()
    .reverse();
  const rows = await Promise.all(
    keys.slice(0, LIMIT).map(async (key) => {
      const row = await json(s3, key);
      const day = key.slice(DECISIONS.length, key.lastIndexOf('/'));
      return { row, day, at: instant(row.decided_at) };
    }),
  );
  return { total: keys.length, rows };
}

export async function read(s3: S3 | undefined) {
  const [waiting, decisions] = await Promise.all([readWaiting(s3), readDecisions(s3)]);
  const failed = 'problem' in waiting || !decisions || decisions.rows.some(({ at }) => at === undefined);
  return { waiting, decisions, ...(failed ? { problem: true } : {}) };
}

const CHECK = {
  what_checked: 'What the check saw',
  our_books: 'Our books',
  broker_says: 'IB says',
  difference: 'Difference',
};
const FOUND = { trading_day: 'Found on', age_trading_days: 'Waiting (trading days)' };
const FIX = { likely_cause: 'Most likely', proposed_fix: 'Proposed fix', why: 'Why' };
const CASH = {
  start_balance: 'Start balance',
  fills: 'Fills',
  interest: 'Interest',
  dividends: 'Dividends',
  flows: 'Flows',
  expected: 'Expected',
  broker: 'Broker',
  input_sources: 'Input sources',
  break_history: 'Break history',
  approval_journal: 'Approval would post',
};
const RULE = {
  rule_id: 'Rule being audited',
  note: 'Why the rule cleared it',
  arithmetic: 'Arithmetic',
  evidence: 'Evidence',
  rule_demoted: 'Rule demoted',
};

const value = (one: unknown): string => html(typeof one === 'string' ? one : JSON.stringify(one));
const fields = (row: Json, labels: Record<string, string>): string =>
  Object.entries(labels)
    .filter(([key]) => Object.hasOwn(row, key))
    .map(([key, label]) => `<li><b>${html(label)}:</b> ${value(row[key])}</li>`)
    .join('');

function item(row: Json): string {
  const details =
    row.review === 'break'
      ? fields(row, FIX) + fields(object(row.tier3), CASH)
      : fields(object(row.rule_clear), RULE) + fields(row, { approval_journal: 'Confirming would post' });
  const lines = fields(row, CHECK) + details + fields(row, FOUND);
  return `<h3>${value(row.headline ?? row.proposal_id ?? 'Waiting item')}</h3>${lines ? `<ul>${lines}</ul>` : ''}`;
}

const age = (row: Json): number => num(row.age_trading_days) ?? -1;

function waitingPage(found: Waiting, now: Date): string {
  if ('problem' in found) return verdict(found.problem, 'unknown');
  const elapsed = now.getTime() - found.made;
  const when = clock(new Date(found.made));
  const problem =
    elapsed < 0
      ? 'What waits is not known: the record time is in the future.'
      : elapsed > MAX_AGE_DAYS * 86_400_000
        ? `Out of date: the waiting record was written ${when}, more than ${MAX_AGE_DAYS} days ago.`
        : undefined;
  const lead = problem ? verdict(problem, 'unknown') : verdict(`Waiting record written ${when}.`, 'plain');
  const queue = found.queue.toSorted((a, b) => age(b) - age(a));
  const breaks = queue.filter((row) => row.review === 'break');
  const audits = queue.filter((row) => row.review === 'audit');
  const other = queue.filter((row) => row.review !== 'break' && row.review !== 'audit');
  return (
    lead +
    (!queue.length && !problem ? '<p>No items are waiting.</p>' : '') +
    heading('Decide these: each difference between our books and IB') +
    breaks.map(item).join('') +
    heading('Check these: changes an approved rule made on its own') +
    audits.map(item).join('') +
    (other.length
      ? heading('Other items waiting') + other.map((row) => `<pre>\n${html(JSON.stringify(row))}</pre>`).join('')
      : '')
  );
}

const COLUMNS = {
  decided_at: 'Decided at',
  decided_by: 'Decided by',
  verdict: 'Verdict',
  class: 'Class',
  trading_day: 'Trading day',
  proposed_nature: 'Proposed nature',
  proposed_action: 'Proposed action',
  decided_nature: 'Decided nature',
  decided_action: 'Decided action',
  note: 'Note',
  proposal_id: 'Proposal ID',
};

type Read = Awaited<ReturnType<typeof read>>;

function decidedPage(found: Read['decisions']): string {
  if (!found) return verdict('The decided list is not known.', 'unknown');
  const { rows, total } = found;
  const count = total ? `<p>${html(`${rows.length} newest of ${total}`)}</p>` : '';
  return (
    count +
    table(
      Object.values(COLUMNS),
      rows
        .toSorted((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity))
        .map(({ row, day, at }) => {
          if (at === undefined) return { cells: [`${day}: decision could not be read.`], tone: 'unknown' };
          return { cells: Object.keys(COLUMNS).map((key) => text(row[key]) || '–') };
        }),
      'No decision recorded.',
    )
  );
}

export function page(found: Read, now: Date): string {
  return waitingPage(found.waiting, now) + heading('Decided, newest first') + decidedPage(found.decisions);
}
