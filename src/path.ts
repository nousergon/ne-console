/**
 * One item's path, opened from its card on Work: each state the issue ledger moved it through, with when, for whom
 * and what it waited for, and each Shipru run on it with the minutes of each stage. It reads the ledger's paths and
 * plan rows and Shipru's issue rows, and keeps no copy; the same text is what /text/work?item= gives Neo.
 */
import { type Cell, heading, table, utcMinute, verdict } from './blocks.ts';
import { html } from './page.ts';
import { fresh, itemReview, type Json, json, list, num, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Every move of each plan item and each recently moved one, written by the hourly issue ledger. */
export const PATHS = 'ops/checks/issue-ledger/paths.json';
const PATHS_MAX_MS = 2 * 3_600_000;
const RUNNER_MAX_MS = 3_600_000;
/** Shipru's stages in order, as its issue rows give each one's minutes. */
const STAGES = ['waiting', 'writing', 'checking', 'reviewing', 'merging'] as const;

/** `repo#N` from `owner/repo#N`, `repo#N` or Shipru's `owner/repo#N:target`; anything else is no item. */
export const itemKey = (value: string | null | undefined): string | undefined => {
  const found = /^(?:[\w.-]+\/)?([\w.-]+)#(\d+)(?::.*)?$/.exec(value ?? '');
  return found ? `${found[1]}#${found[2]}` : undefined;
};

export async function read(s3: S3 | undefined): Promise<Json> {
  return s3 === undefined ? {} : json(s3, PATHS);
}

const when = (value: unknown): string => utcMinute(Date.parse(text(value)));
const linked = (value: unknown): Cell => {
  const url = text(value);
  return url.startsWith('https://') ? { text: url.replace('https://github.com/', ''), href: url } : url || '–';
};

/** The path page for `key` (`repo#N`), from the paths record, the ledger's plan rows and Shipru's record. */
export function page(paths: Json, ledger: Json, shipru: Json, key: string, now: Date): string {
  const moves = fresh(paths, now, PATHS_MAX_MS, "issue ledger's paths", { rows: 'list' });
  const plan = fresh(ledger, now, PATHS_MAX_MS, "issue ledger's plan", { rows: 'list' });
  const runner = fresh(shipru, now, RUNNER_MAX_MS, 'Shipru record', { rows: 'list' });
  const item = list(plan.value.rows).find((row) => row.table === 'item' && itemKey(text(row.item)) === key);
  const mine = list(moves.value.rows)
    .filter((row) => row.table === 'move' && itemKey(text(row.item)) === key)
    .sort((a, b) => (num(a.seq) ?? 0) - (num(b.seq) ?? 0));
  const runs = list(runner.value.rows)
    .filter((row) => row.table === 'issue' && itemKey(text(row.item)) === key)
    .sort((a, b) => Date.parse(text(a.taken)) - Date.parse(text(b.taken)));
  const title = text(item?.title);
  const owner = /^([\w.-]+)\/([\w.-]+)#(\d+)/.exec(text(runs[0]?.item));
  const url = text(item?.url) || (owner ? `https://github.com/${owner[1]}/${owner[2]}/issues/${owner[3]}` : '');
  const name: Cell = url.startsWith('https://') ? { text: `${key}${title ? ` ${title}` : ''}`, href: url } : key;
  const known = [plan.problem, moves.problem, runner.problem].filter((one): one is string => one !== undefined);
  const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
  // A source with a problem is left out of the counts: an empty list there means not known, never none.
  const counted = [
    moves.problem ? undefined : `${plural(mine.length, 'move')} on the ledger`,
    runner.problem ? undefined : plural(runs.length, 'Shipru run'),
  ].filter((one): one is string => one !== undefined);
  const said = !counted.length
    ? `${key}:`
    : mine.length || runs.length || known.length
      ? `${key}: ${counted.join(', ')}.`
      : `Nothing on the ledger or in Shipru's record names ${key}.`;
  const field = (value: unknown): string => text(value) || (plan.problem ? 'not known' : '–');
  const state = field(item?.state);
  const review = itemReview(item);
  let current: Cell = state;
  if (review === null) current = `${state}, review status not known`;
  if (review) {
    const label = `${state}, in review since ${utcMinute(review.since)}`;
    const link = URL.parse(review.url);
    current =
      link?.protocol === 'https:' &&
      link.origin === 'https://github.com' &&
      !link.username &&
      !link.password &&
      !/[<>]/.test(review.url)
        ? { text: label, href: link.href }
        : link?.password
          ? label
          : `${label} (${review.url})`;
  }
  return [
    verdict(known.length ? `${said} Not known in full: ${known.join('; ')}` : said, known.length ? 'unknown' : 'plain'),
    `<p class="note"><a href="?">Back to the board</a> · ${html(`The ledger's moves come from the issue's own history on GitHub; Shipru's runs come from its record. Times are UTC.`)}</p>`,
    `${heading('Issue')}${table(['Issue', 'Track', 'Now'], [{ cells: [name, field(item?.track), current] }], '')}`,
    `${heading('On the ledger')}${table(
      ['When', 'From', 'To', 'Who', 'Waits for', 'Evidence'],
      mine.map((row) => ({
        cells: [
          when(row.at),
          text(row.from) || '–',
          text(row.to) || '–',
          text(row.owner) || '–',
          text(row.waits_for) || '–',
          linked(row.evidence),
        ],
      })),
      moves.problem ? 'Not known: the paths record is not current.' : 'The ledger has no move for it.',
    )}`,
    `${heading('Shipru runs')}${table(
      [
        'Taken',
        'Stage now',
        ...STAGES.map((stage) => `${stage[0]?.toUpperCase()}${stage.slice(1)} (min)`),
        'Ended',
        'Pull request',
        'Trouble',
      ],
      runs.map((row) => ({
        cells: [
          when(row.taken),
          text(row.stage) || '–',
          ...STAGES.map((stage) => String(num(row[`${stage}_minutes`]) ?? '–')),
          when(row.ended),
          linked(row.pull),
          text(row.trouble) || '–',
        ],
      })),
      runner.problem ? 'Not known: the Shipru record is not current.' : 'Shipru has not run on it.',
    )}`,
  ].join('');
}
