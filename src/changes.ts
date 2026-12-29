/**
 * The console's change log: the newest changes merged into its main branch, one line each, as the release was built.
 * `npm run build` writes them from git history into `changes.tsv` beside the compiled shell, so the log is the merge
 * history itself and cannot fall behind it. A shell run from source has no such file and says so.
 */
import { readFileSync } from 'node:fs';
import { table } from './blocks.ts';

/** Where the build writes the log: one `YYYY-MM-DD<TAB>title` line per change, newest first. */
const FILE = new URL('changes.tsv', import.meta.url);
const PULL = 'https://github.com/nousergon/ne-console/pull/';

/** The log as the build wrote it, or undefined when this shell was not built with one. */
export function read(): string | undefined {
  try {
    return readFileSync(FILE, 'utf8');
  } catch {
    return undefined;
  }
}

/** One line's merge date, when it is a real calendar day. */
function day(text: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const at = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text) ? text : undefined;
}

/** The log as a table: date and what changed, linked to the pull request that says why. A line that can't be read is
 * counted, never dropped in silence, and a log with no readable line is not known rather than empty. */
export function block(log: string | undefined): string {
  if (log === undefined) return '<p class="note">Not known: this console was not built with its change log.</p>';
  const lines = log.split('\n').filter((line) => line !== '');
  const rows = lines.flatMap((line) => {
    const tab = line.indexOf('\t');
    const merged = tab > 0 ? day(line.slice(0, tab)) : undefined;
    const title = line.slice(tab + 1);
    if (merged === undefined || !title) return [];
    const pull = / \(#(\d+)\)$/.exec(title);
    const what = pull ? title.slice(0, pull.index) : title;
    return [{ cells: [merged, pull ? { text: what, href: `${PULL}${pull[1]}` } : what] }];
  });
  if (rows.length === 0) return '<p class="note">Not known: no line of this build\'s change log could be read.</p>';
  const lost = lines.length - rows.length;
  const note = lost ? `<p class="note">Not known: ${lost} of its ${lines.length} lines could not be read.</p>` : '';
  return table(['Merged', 'What changed (the pull request says why)'], rows, '') + note;
}
