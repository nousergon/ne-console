/** Home shows the operator's queue in record order. Only the old open-asks rows need a due-date check. */
import { away, html } from './page.ts';
import { calendarDay, clock, head, instant, type Json, type Record_, text } from './record.ts';

const WHAT = 'list of asks';
/** What each closing-condition outcome means to the person reading the list. */
const OUTCOME: Record<string, string> = {
  MET: 'Its closing condition holds: it can be closed.',
  UNMET: 'Waiting on you.',
  UNMEASURABLE: 'Its closing condition could not be read.',
  NO_LINE: 'It has no closing condition.',
  BAD_LINE: 'Its closing condition cannot be parsed.',
};

type Timed = { row: Json; at: number };

/** Keep the waiting queue in record order. A malformed timestamp must never hide work. */
export function split(rows: Json[], now: Date) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
  const due: Json[] = [];
  const later: Json[] = [];
  const scheduled: Timed[] = [];
  const completed: Timed[] = [];
  for (const row of rows) {
    if (!('kind' in row)) {
      const date = calendarDay(row.due);
      if (date !== undefined && date > today) later.push(row);
      else due.push(row);
      continue;
    }
    const starts = instant(row.starts);
    const done = instant(row.done);
    if ((row.starts != null && starts === undefined) || (row.done != null && done === undefined)) due.push(row);
    else if (done !== undefined) completed.push({ row, at: done });
    else if (starts !== undefined && starts > now.getTime()) scheduled.push({ row, at: starts });
    else due.push(row);
  }
  return { now: due, later, scheduled, completed };
}

// record() marks a mismatch between the rows and the verdict as 'from another run'.
export const usable = (found: Record_, now: Date): boolean =>
  !found.unread &&
  found.validUntil !== undefined &&
  found.validUntil >= now &&
  (found.status === 'ok' || found.status === 'attention');

/** Count waiting queue items and only the due, unmet asks from the old record. */
export const waiting = (rows: Json[], now: Date): number =>
  split(rows, now).now.filter((row) => 'kind' in row || text(row.outcome) !== 'MET').length;

function how(row: Json): string | undefined {
  if (row.kind === 'ask') return 'Open it';
  if (row.kind !== 'merge') return undefined;
  if (row.step === 'button') return 'Merge it';
  const command = text(row.command);
  if (row.step === 'command' && command.trim()) return `Run this: <code>${html(command)}</code>`;
  return undefined;
}

function https(value: unknown): URL | undefined {
  const url = URL.parse(text(value));
  return url?.protocol === 'https:' && !url.username && !url.password ? url : undefined;
}

function sentence(row: Json): string | undefined {
  const url = https(row.url);
  if (url?.host !== 'github.com') return undefined;
  const say = text(row.say).trim();
  const todo = away((https(row.link) ?? url).href, say || text(row.title));
  return say ? todo : `${todo} (no sentence yet)`;
}

function action(row: Json): string {
  const title = text(row.title);
  const item = html(text(row.item));
  const step = title.trim() && item.trim() && how(row);
  const todo = step && sentence(row);
  if (!todo) return `<tr><td>${html(title)}</td><td>${item}</td><td>can't be read</td></tr>`;
  return `<tr><td>${todo}</td><td>${item}</td><td>${step}</td></tr>`;
}

function timedList(title: 'Scheduled' | 'Recently completed', rows: Timed[]): string {
  if (!rows.length) return '';
  const scheduled = title === 'Scheduled';
  const items = rows
    .sort((a, b) => (scheduled ? a.at - b.at : b.at - a.at))
    .map(({ row, at }) => {
      const when = clock(new Date(at));
      const label = scheduled && at % 60_000 === 0 ? when.replace(/,? 12:00\sAM PT$/, '') : when;
      return `<li>${label} — ${sentence(row) ?? html(text(row.title))}</li>`;
    })
    .join('');
  return `<h3>${title}</h3><ul>${items}</ul>`;
}

export function asks(found: Record_, now: Date): string {
  // An unread, old or failed list shows only why: its last rows are not shown as current.
  if (!usable(found, now)) return head(found, now, WHAT);
  const heading =
    found.status === 'attention'
      ? `<p class="note">Its check has a remark: ${html(found.summary ?? '')}</p>`
      : head(found, now, WHAT);
  const top = `${heading}<p class="note">A job rebuilds this list from GitHub every 5 minutes. An ask leaves the waiting table when its issue closes or is answered, and a pull request leaves it when it is merged. If the job stops, this block turns red and says when it last ran.</p>`;
  const { now: due, later, scheduled, completed } = split(found.rows, now);
  const first = later
    .map((row) => text(row.due))
    .sort()
    .at(0);
  const note = later.length
    ? `<p class="note">${later.length} more ${later.length === 1 ? 'is' : 'are'} due later, the first on ${html(first ?? '')}.</p>`
    : '';
  const lists = timedList('Scheduled', scheduled) + timedList('Recently completed', completed);
  if (due.length === 0) return `${top}<p>Nothing is waiting on you.</p>${note}${lists}`;
  const rows = due
    .map((row) => {
      if ('kind' in row) return action(row);
      const repo = text(row.repo);
      const number = typeof row.number === 'number' ? row.number : 0;
      const outcome = text(row.outcome);
      const reason = text(row.reason);
      const link = `https://github.com/${encodeURI(repo)}/issues/${number}`;
      const meaning = OUTCOME[outcome] ?? `Unknown outcome ${outcome}.`;
      return `<tr><td>${away(link, text(row.title) || `${repo}#${number}`)}</td><td>${html(`${repo}#${number}`)}</td><td>${html(meaning)}${reason ? ` ${html(reason)}` : ''}</td></tr>`;
    })
    .join('');
  return `${top}<table><thead><tr><th>To do</th><th>Where</th><th>How</th></tr></thead><tbody>${rows}</tbody></table>${note}${lists}`;
}
