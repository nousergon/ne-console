/**
 * The asks waiting on the operator, read from the open-asks check's record in S3. The check lists every open ask
 * issue and measures its closing condition; this only shows that list. Nothing here touches the database or GitHub.
 */
import { html } from './page.ts';
import { head, type Json, problem, type Record_, text } from './record.ts';

const WHAT = 'list of asks';
/** What each closing-condition outcome means to the person reading the list. */
const OUTCOME: Record<string, string> = {
  MET: 'Its closing condition holds: it can be closed.',
  UNMET: 'Waiting on you.',
  UNMEASURABLE: 'Its closing condition could not be read.',
  NO_LINE: 'It has no closing condition.',
  BAD_LINE: 'Its closing condition cannot be parsed.',
  APPROVAL: 'A pull request on a red line: it waits for your approval.',
};

/**
 * The asks due now and those due later. An ask whose `due` date (YYYY-MM-DD) is after today in Pacific time is not
 * yet waiting on anyone; a row without a date, or with one that is not a date, is due now.
 */
export function split(rows: Json[], now: Date): { now: Json[]; later: Json[] } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
  const later = (row: Json): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text(row.due)) && text(row.due) > today;
  return { now: rows.filter((row) => !later(row)), later: rows.filter(later) };
}

/** How many asks wait on the operator now: due now and not already met. */
export const waiting = (rows: Json[], now: Date): number =>
  split(rows, now).now.filter((row) => text(row.outcome) !== 'MET').length;

/** The list as HTML: its problem line first when there is one, then one row per ask. */
export function asks(found: Record_, now: Date): string {
  // An unread, old or failed list shows only why: its last rows are not shown as current.
  if (problem(found, now, WHAT)) return head(found, now, WHAT);
  const top = `${head(found, now, WHAT)}<p class="note">A job rebuilds this list from GitHub every hour, and an ask leaves it when its issue or pull request closes. If a run is missed for 90 minutes, this block turns red and says when it last ran.</p>`;
  const { now: due, later } = split(found.rows, now);
  const first = later
    .map((row) => text(row.due))
    .sort()
    .at(0);
  const note = later.length
    ? `<p class="note">${later.length} more ${later.length === 1 ? 'is' : 'are'} due later, the first on ${html(first ?? '')}.</p>`
    : '';
  if (due.length === 0) return `${top}<p>Nothing is waiting on you.</p>${note}`;
  const rows = due
    .map((row) => {
      const repo = text(row.repo);
      const number = typeof row.number === 'number' ? row.number : 0;
      const outcome = text(row.outcome);
      // A pull request's reason is its Merge: line; only the part before its first " · " names the red line.
      const reason =
        text(row.kind) === 'pull' ? `(${text(row.reason).split(' · ')[0]})`.replace('()', '') : text(row.reason);
      const link = `https://github.com/${encodeURI(repo)}/${text(row.kind) === 'pull' ? 'pull' : 'issues'}/${number}`;
      const meaning = OUTCOME[outcome] ?? `Unknown outcome ${outcome}.`;
      return `<tr><td><a href="${html(link)}" target="_blank" rel="noopener">${html(text(row.title) || `${repo}#${number}`)}</a></td><td>${html(`${repo}#${number}`)}</td><td>${html(meaning)}${reason ? ` ${html(reason)}` : ''}</td></tr>`;
    })
    .join('');
  return `${top}<table><thead><tr><th>Ask</th><th>Where</th><th>State</th></tr></thead><tbody>${rows}</tbody></table>${note}`;
}
