/**
 * The Actions page: what is waiting on the operator, read from the open-asks check's record in S3. The check lists
 * every open ask issue and measures its closing condition; this page only shows that list. A list that is missing,
 * unreadable or past its own valid-until time says so above the rows, so an empty or old list never reads as
 * nothing to do. Nothing here touches the database or GitHub.
 */
import { html } from './page.ts';
import type { S3 } from './s3.ts';

type Ask = { repo: string; number: number; title: string; outcome: string; reason: string };
export type Asks = { asks: Ask[]; problem?: string; ranAt?: Date };

/** What each closing-condition outcome means to the person reading the list. */
const OUTCOME: Record<string, string> = {
  MET: 'Its closing condition holds: it can be closed.',
  UNMET: 'Waiting on you.',
  UNMEASURABLE: 'Its closing condition could not be read.',
  NO_LINE: 'It has no closing condition.',
  BAD_LINE: 'Its closing condition cannot be parsed.',
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const time = (value: unknown): Date | undefined => {
  const parsed = typeof value === 'string' ? new Date(value) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
};

/** Read the check's verdict and rows under `prefix` (for example `ops/checks/open-asks/`). */
export async function asks(s3: S3 | undefined, prefix: string | undefined, now: Date): Promise<Asks> {
  if (s3 === undefined || !prefix) return { asks: [], problem: 'The page has no record store configured.' };
  const [verdict, listed] = await Promise.allSettled([s3.get(`${prefix}latest.json`), s3.get(`${prefix}rows.json`)]);
  let rows: unknown;
  try {
    rows = listed.status === 'fulfilled' ? (JSON.parse(listed.value) as { rows?: unknown }).rows : undefined;
  } catch {
    rows = undefined;
  }
  if (!Array.isArray(rows)) return { asks: [], problem: 'The list of asks could not be read.' };
  const found = rows
    .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    .map((row) => ({
      repo: text(row.repo),
      number: typeof row.number === 'number' ? row.number : 0,
      title: text(row.title),
      outcome: text(row.outcome),
      reason: text(row.reason),
    }));
  let record: Record<string, unknown> = {};
  try {
    record = verdict.status === 'fulfilled' ? (JSON.parse(verdict.value) as Record<string, unknown>) : {};
  } catch {
    record = {};
  }
  const ranAt = time(record.ran_at);
  const validUntil = time(record.valid_until);
  const result: Asks = { asks: found };
  if (ranAt) result.ranAt = ranAt;
  if (validUntil === undefined || validUntil.getTime() < now.getTime()) {
    result.problem = `This list is out of date: its check last ran ${ranAt?.toISOString() ?? 'at an unknown time'}.`;
  } else if (record.status !== 'ok') {
    result.problem = `Its check says ${text(record.status) || 'nothing'}: ${text(record.summary)}`;
  }
  return result;
}

/** The list as HTML: a problem line first when there is one, then one row per ask. */
export function page(found: Asks, now: Date): string {
  const head = found.problem
    ? `<p class="problem">${html(found.problem)}</p>`
    : `<p class="as-of">Checked ${html(found.ranAt?.toISOString().replace('T', ' ').slice(0, 16) ?? '')} UTC, read ${html(now.toISOString().replace('T', ' ').slice(0, 16))} UTC</p>`;
  if (found.asks.length === 0) return `${head}<p>${found.problem ? '' : 'Nothing is waiting on you.'}</p>`;
  const rows = found.asks
    .map((ask) => {
      const link = `https://github.com/${encodeURI(ask.repo)}/issues/${ask.number}`;
      const meaning = OUTCOME[ask.outcome] ?? `Unknown outcome ${ask.outcome}.`;
      return `<tr><td><a href="${html(link)}" target="_blank" rel="noopener">${html(ask.title || `${ask.repo}#${ask.number}`)}</a></td><td>${html(`${ask.repo}#${ask.number}`)}</td><td>${html(meaning)}${ask.reason ? ` ${html(ask.reason)}` : ''}</td></tr>`;
    })
    .join('');
  return `${head}<table><thead><tr><th>Ask</th><th>Issue</th><th>State</th></tr></thead><tbody>${rows}</tbody></table>`;
}
