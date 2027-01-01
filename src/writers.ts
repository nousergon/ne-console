import { table } from './blocks.ts';
import { FEW } from './pairs.ts';
import { instant, type Json, text } from './record.ts';

const DAYS = 7;
const SIZES = [1, 2, 3, 4, 5];
const ALONE = 'No model reviews its own work, so the reviewers differ from writer to writer.';

/** A percent says little about a few reviews, so those show only their counts. */
function cell(found: Json[] = []): string {
  if (!found.length) return '–';
  const passed = found.filter((row) => row.refused === false).length;
  const counts = `${passed} of ${found.length}`;
  return found.length < FEW ? counts : `${Math.round((100 * passed) / found.length)}% (${counts})`;
}

/** Shipru's own first reviews by size, busiest writer first across all sizes. */
export function writers(rows: Json[], now: Date): string {
  const heading = `<h2>How often each writer's work passes its first review, last ${DAYS} days</h2>`;
  const end = now.getTime();
  const start = end - DAYS * 86_400_000;
  const all = new Set<unknown>();
  const first = new Map<unknown, Json | undefined>();
  for (const row of rows) {
    if (row.table !== 'review') continue;
    const key = row.key == null || row.key === '' ? Symbol() : row.key;
    all.add(key);
    if (row.whose !== 'own' || row.first !== true || first.get(key)) continue;
    const at = instant(row.at);
    if (at !== undefined && (at < start || at > end)) continue;
    // An incomplete copy counts as unread only until a complete one turns up.
    const readable = at !== undefined && text(row.writer).trim() && typeof row.refused === 'boolean';
    first.set(key, readable ? row : undefined);
  }
  if (!all.size) return `${heading}<p>Not known: the record has no review rows.</p>`;

  const reviews = [...first.values()].filter((row) => row !== undefined);
  const unread = first.size - reviews.length;
  const left = unread ? ` Not known: ${unread} of ${all.size} review rows were left out.` : '';
  const note = `<p class="note">${ALONE}${left}</p>`;
  if (!reviews.length && unread) return heading + note;

  const size = (row: Json) => SIZES.find((one) => one === row.level);
  const columns = reviews.some((row) => size(row) === undefined) ? [...SIZES, undefined] : SIZES;
  const body = [...Map.groupBy(reviews, (row) => text(row.writer))]
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([writer, group]) => {
      const sizes = Map.groupBy(group, size);
      return { cells: [writer, ...columns.map((one) => cell(sizes.get(one)))] };
    });
  const heads = ['Writer', ...columns.map((one) => (one ? `Size ${one}` : 'Not rated'))];
  return heading + table(heads, body, `No first review in the last ${DAYS} days.`) + note;
}
