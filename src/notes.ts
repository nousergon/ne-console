/**
 * The small points Shipru's reviews note without refusing a change: Shipru's `note` rows, counted by repository and
 * rubric point, then the newest notes. A note's words come from the record at read time and are only ever shown here.
 */
import { table } from './blocks.ts';
import { html } from './page.ts';
import { type Json, text } from './record.ts';

/** The newest notes listed under the counts; the counts cover them all. */
export const NEWEST = 50;
const NONE = 'none';

export function notes(rows: Json[]): string {
  const found = rows.filter((row) => row.table === 'note');
  const head = '<h2>What reviews note without refusing</h2>';
  if (found.length === 0) return `${head}<p>Not known: the record has no note rows.</p>`;
  const rule = (row: Json): string => text(row.rule) || NONE;
  const rules = [...new Set(found.map(rule))].sort((a, b) => (a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b)));
  const repos = [...new Set(found.map((row) => text(row.repo) || '(none)'))].sort();
  const counts = table(
    ['Repository', ...rules.map((name) => (name === NONE ? 'No point named' : name)), 'All'],
    repos.map((repo) => {
      const mine = found.filter((row) => (text(row.repo) || '(none)') === repo);
      return {
        cells: [
          repo,
          ...rules.map((name) => String(mine.filter((row) => rule(row) === name).length)),
          String(mine.length),
        ],
      };
    }),
    'No note recorded.',
  );
  const newest = [...found].sort((a, b) => text(b.seen).localeCompare(text(a.seen))).slice(0, NEWEST);
  const list = table(
    ['Seen', 'Change', 'Point', 'Where', 'Note', 'Reviewer'],
    newest.map((row) => ({
      cells: [
        text(row.seen).slice(0, 16).replace('T', ' '),
        text(row.item),
        rule(row) === NONE ? '–' : rule(row),
        [text(row.file), text(row.line)].filter(Boolean).join(':'),
        text(row.problem),
        text(row.model),
      ],
    })),
    'No note recorded.',
  );
  return [
    head,
    `<p class="note">${html(`Points a passing or failing review raised beside its verdict, ${found.length} in Shipru's record. The rubric point is the line of the review rubric the note names.`)}</p>`,
    counts,
    `<h3>${html(found.length > NEWEST ? `The newest ${NEWEST} of ${found.length}` : 'Every note')}</h3>`,
    list,
  ].join('');
}
