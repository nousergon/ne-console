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

/** The log as a table: date and what changed, linked to the pull request that says why. */
export function block(log: string | undefined): string {
  if (log === undefined) return '<p class="note">Not known: this console was not built with its change log.</p>';
  const rows = log
    .split('\n')
    .map((line) => line.split('\t'))
    .flatMap(([day = '', title = '']) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !title) return [];
      const pull = / \(#(\d+)\)$/.exec(title);
      const what = pull ? title.slice(0, pull.index) : title;
      return [{ cells: [day, pull ? { text: what, href: `${PULL}${pull[1]}` } : what] }];
    });
  return table(['Merged', 'What changed (the pull request says why)'], rows, 'The change log is empty.');
}
