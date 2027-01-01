import { table } from './blocks.ts';
import { FEW, share } from './pairs.ts';
import { instant, type Json, text } from './record.ts';

const DAYS = 7;
const LEVELS = ['low', 'mid', 'high', 'not rated'];

function level(row: Json): string {
  const value = text(row.complexity);
  if (value === 'medium') return 'mid';
  return LEVELS.includes(value) ? value : 'not rated';
}

/** Shipru's own first reviews, busiest writer first across all levels. */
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
  const note = unread ? `<p class="note">Not known: ${unread} of ${all.size} review rows were left out.</p>` : '';
  if (!reviews.length && unread) return heading + note;

  const body = [...Map.groupBy(reviews, (row) => text(row.writer))]
    .sort(([, a], [, b]) => b.length - a.length)
    .flatMap(([writer, group]) => {
      const levels = Map.groupBy(group, level);
      return LEVELS.flatMap((name) => {
        const found = levels.get(name);
        if (!found) return [];
        const passed = found.filter((row) => row.refused === false).length;
        return [{ cells: [writer, name, String(found.length), share(passed, found.length, found.length < FEW)] }];
      });
    });
  return (
    heading +
    note +
    table(['Writer', 'Level', 'First reviews', 'Passed'], body, `No first review in the last ${DAYS} days.`)
  );
}
