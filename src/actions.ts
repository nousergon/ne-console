/**
 * The asks waiting on the operator, read from the open-asks check's record in S3. The check lists every open ask
 * issue and measures its closing condition; this only shows that list. Nothing here touches the database or GitHub.
 */
import { html } from './page.ts';
import { head, problem, type Record_, text } from './record.ts';

const WHAT = 'list of asks';
/** What each closing-condition outcome means to the person reading the list. */
const OUTCOME: Record<string, string> = {
  MET: 'Its closing condition holds: it can be closed.',
  UNMET: 'Waiting on you.',
  UNMEASURABLE: 'Its closing condition could not be read.',
  NO_LINE: 'It has no closing condition.',
  BAD_LINE: 'Its closing condition cannot be parsed.',
};

/** The list as HTML: its problem line first when there is one, then one row per ask. */
export function asks(found: Record_, now: Date): string {
  // An unread, old or failed list shows only why: its last rows are not shown as current.
  if (problem(found, now, WHAT)) return head(found, now, WHAT);
  const top = head(found, now, WHAT);
  if (found.rows.length === 0) return `${top}<p>Nothing is waiting on you.</p>`;
  const rows = found.rows
    .map((row) => {
      const repo = text(row.repo);
      const number = typeof row.number === 'number' ? row.number : 0;
      const outcome = text(row.outcome);
      const reason = text(row.reason);
      const link = `https://github.com/${encodeURI(repo)}/issues/${number}`;
      const meaning = OUTCOME[outcome] ?? `Unknown outcome ${outcome}.`;
      return `<tr><td><a href="${html(link)}" target="_blank" rel="noopener">${html(text(row.title) || `${repo}#${number}`)}</a></td><td>${html(`${repo}#${number}`)}</td><td>${html(meaning)}${reason ? ` ${html(reason)}` : ''}</td></tr>`;
    })
    .join('');
  return `${top}<table><thead><tr><th>Ask</th><th>Issue</th><th>State</th></tr></thead><tbody>${rows}</tbody></table>`;
}
