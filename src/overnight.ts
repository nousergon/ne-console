/**
 * Overnight, for the reader who opens Home in the morning: faults that opened since 7 PM Pacific and whether each has
 * recovered, and the pull requests merged since then by repository. Both come from rolling 24-hour files that two
 * hourly checks write; a file that is missing or over three hours old reads not known, never "nothing happened".
 */
import { type Cell, table } from './blocks.ts';
import { html } from './page.ts';
import { closes } from './praxis.ts';
import { clock, type Json, list, object, text } from './record.ts';
import type { S3 } from './s3.ts';

export const MERGED = 'ops/checks/issue-ledger/merged.json';
export const FAULTS = 'ops/checks/alerts-catalog-load/recent.json';
/** Both files are written hourly; past this they say nothing about the night. */
const MAX_MS = 3 * 3_600_000;
/** Faults shown by name, still open first and newest first; the rest are counted. */
const SHOWN = 12;

export type Read = { merged: Json; faults: Json };

export async function read(s3: S3 | undefined): Promise<Read> {
  const one = async (key: string): Promise<Json> => {
    try {
      return s3 ? object(JSON.parse(await s3.get(key))) : {};
    } catch {
      return {};
    }
  };
  const [merged, faults] = await Promise.all([one(MERGED), one(FAULTS)]);
  return { merged, faults };
}

/** The last 7 PM Pacific at or before `now`: when the night, and Praxis's day, began. */
export function since(now: Date): number {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
  const back = (days: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  const tonight = closes(back(1));
  return tonight <= now.getTime() ? tonight : closes(back(2));
}

/** Why a file can't be used at `now`, if it can't: unread, not a list, no time, or older than three hours. */
function unusable(found: Json, now: Date, what: string): string | undefined {
  const at = Date.parse(text(found.generated_utc));
  if (!Object.keys(found).length) return `The ${what} could not be read.`;
  if (!Array.isArray(found.rows)) return `The ${what} has no list of rows.`;
  if (Number.isNaN(at)) return `The ${what} does not say when it was written.`;
  return now.getTime() - at > MAX_MS ? `The ${what} is out of date: it was written ${clock(new Date(at))}.` : undefined;
}

const after = (value: unknown, from: number): boolean => {
  const at = Date.parse(text(value));
  return !Number.isNaN(at) && at >= from;
};

/** The block as HTML, and the problems that make it not known, for the page's first lines. */
export function block(found: Read, now: Date): { html: string; problems: string[] } {
  const from = since(now);
  const faultsProblem = unusable(found.faults, now, 'list of recent faults');
  const mergedProblem = unusable(found.merged, now, 'list of merged pull requests');
  const opened = faultsProblem ? [] : list(found.faults.rows).filter((row) => after(row.opened_at, from));
  const open = opened.filter((row) => !text(row.closed_at)).length;
  const faults = faultsProblem
    ? `<p>${html(faultsProblem)}</p>`
    : `<p>${opened.length} fault${opened.length === 1 ? '' : 's'} opened since ${html(clock(new Date(from)))}; ${open} still open.</p>${table(
        ['Component', 'What', 'Opened', 'Now'],
        [...opened]
          .sort(
            (a, b) =>
              Number(Boolean(text(a.closed_at))) - Number(Boolean(text(b.closed_at))) ||
              text(b.opened_at).localeCompare(text(a.opened_at)),
          )
          .slice(0, SHOWN)
          .map((row) => ({
            cells: [
              text(row.component) || '–',
              text(row.work_link).startsWith('https://')
                ? { text: text(row.condition) || 'open the fault', href: text(row.work_link) }
                : text(row.condition) || '–',
              clock(new Date(text(row.opened_at))),
              text(row.closed_at)
                ? `recovered ${clock(new Date(text(row.closed_at)))}${text(row.close_reason) ? ` (${text(row.close_reason)})` : ''}`
                : 'still open',
            ] as Cell[],
            tone: text(row.closed_at) ? 'plain' : 'bad',
          })),
        'No fault opened.',
      )}${opened.length > SHOWN ? `<p>Shown: ${SHOWN}, the still-open ones first, then the newest. ${opened.length - SHOWN} more not shown; the Platform page lists every open fault.</p>` : ''}`;
  const merged = mergedProblem ? [] : list(found.merged.rows).filter((row) => after(row.merged_at, from));
  const byRepo = new Map<string, number>();
  for (const row of merged) byRepo.set(text(row.repo) || 'unknown', (byRepo.get(text(row.repo) || 'unknown') ?? 0) + 1);
  const pulls = mergedProblem
    ? `<p>${html(mergedProblem)}</p>`
    : `<p>${merged.length} pull request${merged.length === 1 ? '' : 's'} merged since ${html(clock(new Date(from)))}.</p>${table(
        ['Repository', 'Merged'],
        [...byRepo.entries()].sort((a, b) => b[1] - a[1]).map(([repo, count]) => ({ cells: [repo, String(count)] })),
        'None merged.',
      )}`;
  return {
    html: `<h3>Faults</h3>${faults}<h3>Merged</h3>${pulls}`,
    problems: [faultsProblem, mergedProblem].filter((one): one is string => one !== undefined),
  };
}
