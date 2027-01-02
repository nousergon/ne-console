/**
 * Overnight, for the reader who opens Home in the morning: faults that opened since 7 PM Pacific and whether each has
 * recovered, and the pull requests merged since then by repository. Both come from rolling 24-hour files that two
 * hourly checks write; a file that is missing or over three hours old reads not known, never "nothing happened".
 */
import { type Cell, table } from './blocks.ts';
import { nextStep } from './faults.ts';
import { html } from './page.ts';
import { clock, instant, type Json, json, list, num, object, text } from './record.ts';
import type { S3 } from './s3.ts';

export const MERGED = 'ops/checks/issue-ledger/merged.json';
export const FAULTS = 'ops/checks/alerts-catalog-load/recent.json';
/** Paid GitHub Actions minutes so far today (UTC), by private repository; public repositories run free. */
export const ACTIONS = 'ops/checks/actions-workflows/today.json';
/** Both files are written hourly; past this they say nothing about the night. */
const MAX_MS = 3 * 3_600_000;
/** Faults shown by name, still open first and newest first; the rest are counted. */
const SHOWN = 12;

export type Read = { merged: Json; faults: Json; actions: Json };

export async function read(s3: S3 | undefined): Promise<Read> {
  const [merged, faults, actions] = await Promise.all([json(s3, MERGED), json(s3, FAULTS), json(s3, ACTIONS)]);
  return { merged, faults, actions };
}

/**
 * When the night labelled `day` (YYYY-MM-DD) closes: a night runs from 7 PM Pacific on that date to 7 PM Pacific the
 * next, so it is labelled by the evening it starts. NaN for a value that is not a date.
 */
export function closes(day: string): number {
  const start = Date.parse(`${day}T00:00:00Z`);
  // Date.parse rolls an impossible date over (02-30 is 03-02): only a date that reads back the same is a date.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== day)
    return Number.NaN;
  // 7 PM Pacific the next day is 02:00 or 03:00 UTC the day after, by daylight time; take the one Pacific calls 19:00.
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
  const at = [2, 3].map((h) => start + (2 * 24 + h) * 3_600_000).find((t) => hour.format(new Date(t)) === '19');
  return at ?? start + (2 * 24 + 3) * 3_600_000;
}

/** The last 7 PM Pacific at or before `now`: when the night began. */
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

/** The block as HTML, and the problems that make it not known, for the page's first lines. */
export function block(found: Read, now: Date): { html: string; problems: string[] } {
  const from = since(now);
  const problems: string[] = [];
  function recent(file: Json, field: string, what: string) {
    const problem = unusable(file, now, `list of ${what}`);
    if (problem) {
      problems.push(problem);
      return { rows: [], problem };
    }
    const all = list(file.rows);
    let missing = 0;
    const rows = all.filter((row) => {
      const at = instant(row[field]);
      if (at === undefined) missing++;
      return at !== undefined && at >= from;
    });
    if (missing) {
      const reason = `${missing} of ${all.length} ${what} have no readable time and are left out.`;
      problems.push(reason);
      if (!rows.length) return { rows, problem: `Not known: ${reason}` };
    }
    return { rows, prefix: missing ? 'Among rows with readable times, ' : '' };
  }
  const {
    rows: opened,
    problem: faultsProblem,
    prefix: faultsPrefix,
  } = recent(found.faults, 'opened_at', 'recent faults');
  const open = opened.filter((row) => !text(row.closed_at)).length;
  const faults = faultsProblem
    ? `<p>${html(faultsProblem)}</p>`
    : `<p>${faultsPrefix}${opened.length} fault${opened.length === 1 ? '' : 's'} opened since ${html(clock(new Date(from)))}; ${open} still open.</p>${table(
        ['Job', 'What', 'Opened', 'Now', 'Next step'],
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
              text(row.closed_at) ? 'Nothing: it recovered.' : nextStep(text(row.treatment)),
            ] as Cell[],
            tone: text(row.closed_at) ? 'plain' : 'bad',
          })),
        'No fault opened.',
      )}${opened.length > SHOWN ? `<p>Shown: ${SHOWN}, the still-open ones first, then the newest. ${opened.length - SHOWN} more not shown; the Platform page lists every open fault.</p>` : ''}`;
  const {
    rows: merged,
    problem: mergedProblem,
    prefix: mergedPrefix,
  } = recent(found.merged, 'merged_at', 'merged pull requests');
  const byRepo = new Map<string, number>();
  for (const row of merged) byRepo.set(text(row.repo) || 'unknown', (byRepo.get(text(row.repo) || 'unknown') ?? 0) + 1);
  // Actions minutes come by UTC day, not from 7 PM: the column says which window it counts, and an unread or old file
  // reads not known, never zero.
  const actionsAt = Date.parse(text(found.actions.generated_utc));
  // After UTC midnight the record still holds yesterday until the meter runs: its window must start today.
  const actionsOk =
    Array.isArray(found.actions.repositories) &&
    !Number.isNaN(actionsAt) &&
    now.getTime() - actionsAt <= MAX_MS &&
    text(object(found.actions.window).start).slice(0, 10) === now.toISOString().slice(0, 10);
  const minutes = new Map(
    list(found.actions.repositories).map((row) => {
      const value = num(row.minutes);
      return [text(row.repo), value !== undefined && value >= 0 ? String(Math.round(value)) : 'not known'];
    }),
  );
  const burn = (repo: string): string => {
    if (!actionsOk) return 'not known';
    const short = repo.split('/').pop() ?? repo;
    return minutes.get(short) ?? 'none recorded';
  };
  const pulls = mergedProblem
    ? `<p>${html(mergedProblem)}</p>`
    : `<p>${mergedPrefix}${merged.length} pull request${merged.length === 1 ? '' : 's'} merged since ${html(clock(new Date(from)))}. Actions minutes are GitHub's paid minutes for each repository so far today (from midnight UTC${actionsOk ? `, counted ${html(clock(new Date(actionsAt)))}` : ''}); a public repository runs free and has no row in the minutes record. No record gives minutes per pull request.</p>${table(
        ['Repository', 'Merged', 'Paid Actions minutes today'],
        [...byRepo.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([repo, count]) => ({ cells: [repo, String(count), burn(repo)] })),
        'None merged.',
      )}`;
  return {
    html: `<h3>Faults</h3>${faults}<h3>Merged</h3>${pulls}`,
    problems,
  };
}
