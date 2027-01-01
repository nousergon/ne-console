import { heading } from './blocks.ts';
import { away, html } from './page.ts';
import { trackTitles } from './plan.ts';
import { clock, fresh, instant, type Json, list, text } from './record.ts';
import { DAY_MS, GEN_ISSUE, issue, leadRecord, MAX_MS } from './work.ts';

const LIMIT = 40;

// Reject dots in owners, path traversal and nonpositive issue numbers.
const githubIssue = (item: string) => GEN_ISSUE.test(item) && !/^[^/]*\.|\/\.{1,2}#|#0/.test(item);

function link(item: string): string {
  const { url } = issue(item);
  return githubIssue(item) && url ? away(url, item) : html(item);
}

/** Count the whole day before limiting the detail to the newest runs. */
export function leads(found: Json | undefined, now: Date, ledger?: Json): string {
  const title = heading('What the leads did, last 24 hours');
  const read = leadRecord(found, now);
  if (read.problem) return `${title}<p class="problem">What the leads did is not known. ${html(read.problem)}</p>`;

  const runs = new Map<string | Json, { row: Json; taken: number; track: string; ended: number | undefined }>();
  let skipped = 0;
  for (const row of list(read.value.rows)) {
    if (!text(row.table)) {
      skipped++;
      continue;
    }
    if (row.table !== 'lead_run') continue;
    const taken = instant(row.taken);
    if (taken !== undefined && (taken > now.getTime() || taken < now.getTime() - DAY_MS)) continue;
    const track = text(row.track);
    if (taken === undefined || !githubIssue(track)) {
      skipped++;
      continue;
    }
    // Without a fire there is no evidence two rows describe the same run.
    const key = text(row.fire) || row;
    if (runs.get(key)?.ended !== undefined) continue;
    const end = instant(row.ended);
    const ended = end !== undefined && end >= taken && end <= now.getTime() ? end : undefined;
    runs.set(key, { row, taken, track, ended });
  }
  const warning = skipped
    ? `<p class="problem">Rows left out for an unreadable table, start or track: ${skipped}.</p>`
    : '';
  if (!runs.size) return title + (warning || '<p>No lead ran in the last 24 hours.</p>');

  const sorted = [...runs.values()]
    .sort((a, b) => b.taken - a.taken)
    .map(({ row, ...run }) => ({
      ...run,
      reason: row.reason == null ? '' : typeof row.reason === 'string' ? row.reason : undefined,
      running: row.ended == null || row.ended === '',
      said: text(row.summary) || text(row.text) || text(row.said),
      items: Array.isArray(row.planned)
        ? row.planned.map((item) => text(item) || 'not known').filter((item) => item !== run.track)
        : undefined,
    }));
  const plan = fresh(ledger, now, MAX_MS.ledger, "issue ledger's plan", { rows: 'list' });
  const titles = trackTitles(list(plan.value.rows));
  const trackLink = (track: string) => {
    const { key, url } = issue(track);
    const name = titles.get(track) ?? titles.get(key);
    return name && url ? away(url, name, track) : html(track);
  };
  const summary = [];
  for (const [track, group] of Map.groupBy(sorted, (run) => run.track)) {
    const failed = group.some((run) => run.reason === undefined)
      ? 'not known'
      : group.filter((run) => run.reason).length;
    const issues = new Set(group.flatMap((run) => run.items ?? []));
    const count = group.every((run) => run.items?.every(githubIssue)) ? issues.size : 'not known';
    summary.push(`<p>${trackLink(track)} · Runs: ${group.length} · Failed: ${failed} · Distinct issues: ${count}</p>`);
  }
  const rows = sorted.slice(0, LIMIT).map(({ taken, track, ended, running, reason, said, items }) => {
    const minutes = ended !== undefined ? Math.round((ended - taken) / 60_000) : '–';
    const result = reason
      ? `failed: ${reason}`
      : running
        ? 'running'
        : ended === undefined || reason === undefined
          ? 'not known'
          : said || 'not known';
    const links = items ? items.map(link).join(', ') : 'not known';
    return `<tr><td>${html(clock(new Date(taken)))}</td><td>${trackLink(track)}</td><td>${minutes}</td><td>${links}</td><td>${html(result)}</td></tr>`;
  });
  const more = sorted.length - rows.length;
  return [
    title,
    warning,
    ...summary,
    '<table><thead><tr><th>Started</th><th>Track</th><th>Minutes</th><th>Issues</th><th>What it said</th></tr></thead>',
    `<tbody>${rows.join('')}</tbody></table>`,
    more ? `<p class="note">Older runs left out: ${more}.</p>` : '',
  ].join('');
}
