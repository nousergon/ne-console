import { table } from './blocks.ts';
import { html } from './page.ts';
import { fresh, instant, type Json, list, text } from './record.ts';

export const LEVELS = 'ops/checks/issue-ledger/levels.json';
const DAYS = 7;

/** Both ledger tables have a fixed three-hour limit, regardless of any cadence in the record. */
export function ledgerProblem({ generated_utc, rows }: Json, now: Date, name: string): string | undefined {
  const written = instant(generated_utc);
  if (written === undefined || written > now.getTime()) return `missing or invalid ${name} timestamp`;
  return fresh({ generated_utc, rows }, now, 3 * 3_600_000, `${name} record`, { rows: 'list' }).problem;
}

export function sizes(found: Json, now: Date): string {
  const heading = `<h2>Issues by size, last ${DAYS} days</h2>`;
  const problem = ledgerProblem(found, now, 'levels');
  if (problem) return `${heading}<p>Not known: ${html(problem)}</p>`;

  const end = now.getTime();
  const start = end - DAYS * 86_400_000;
  const within = (at: number | undefined) => at !== undefined && at >= start && at <= end;
  const counts = new Map([1, 2, 3, 4, 5, null].map((level) => [level, { written: 0, landed: 0 }]));
  const seenWritten = new Set<string>();
  const seenLanded = new Set<string>();
  let omitted = 0;
  let rated = 0;
  let large = 0;
  for (const { repo, number, level, written_at, landed_at } of list(found.rows)) {
    const count = level === null || typeof level === 'number' ? counts.get(level) : undefined;
    const written = instant(written_at);
    const landed = instant(landed_at);
    if (
      !count ||
      written === undefined ||
      !text(repo).trim() ||
      !Number.isSafeInteger(number) ||
      (landed_at !== null && landed === undefined)
    ) {
      omitted++;
      continue;
    }
    const issue = `${repo}#${number}`;
    if (within(written) && !seenWritten.has(issue)) {
      seenWritten.add(issue);
      count.written++;
      if (typeof level === 'number') {
        rated++;
        if (level >= 3) large++;
      }
    }
    if (within(landed) && !seenLanded.has(issue)) {
      seenLanded.add(issue);
      count.landed++;
    }
  }

  const summary = rated
    ? `${large} of ${rated} issues written had size 3 or more (${Math.round((100 * large) / rated)}%)`
    : counts.get(null)?.written
      ? 'No rated issues were written.'
      : 'No issues were written.';
  const rows = [...counts]
    .filter(([level, count]) => level !== null || count.written || count.landed)
    .map(([level, count]) => ({ cells: [String(level ?? 'Not rated'), String(count.written), String(count.landed)] }));
  const note = omitted ? `<p class="note">Left out ${omitted} invalid ${omitted === 1 ? 'row' : 'rows'}.</p>` : '';
  return `${heading}<p class="note">${summary}</p>${table(['Size', 'Written', 'Landed'], rows, '')}${note}`;
}
