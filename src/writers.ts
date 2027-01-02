import { table } from './blocks.ts';
import { FEW } from './pairs.ts';
import { instant, type Json, text } from './record.ts';

const DAYS = 7;
const SIZES = [1, 2, 3, 4, 5];
const ALONE = 'No model reviews its own work, so the reviewers differ from writer to writer.';

/** How many of these reviews passed, or refused. A percent says little about a few, so those show only their counts. */
export function share(found: Json[] = [], refused = false): string {
  if (!found.length) return '–';
  const these = found.filter((row) => row.refused === refused).length;
  const counts = `${these} of ${found.length}`;
  return found.length < FEW ? counts : `${Math.round((100 * these) / found.length)}% (${counts})`;
}

/**
 * The block about the reviews of Shipru's own changes in the window, each of them once. Every block takes the same copy
 * of a review and wants the same of it, writer and reviewer both, so their counts agree. The note says how many are
 * left out.
 */
export function reviewed(
  rows: Json[],
  now: Date,
  show: { title: string; about: string; firstOnly: boolean; empty: string },
  build: (reviews: Json[]) => { heads: string[]; body: { cells: string[] }[] },
): string {
  const heading = `<h2>${show.title}, last ${DAYS} days</h2>`;
  const end = now.getTime();
  const start = end - DAYS * 86_400_000;
  const all = new Set<unknown>();
  const found = new Map<unknown, { row: Json; readable: boolean }>();
  for (const row of rows) {
    if (row.table !== 'review') continue;
    const key = row.key == null || row.key === '' ? Symbol() : row.key;
    all.add(key);
    if (row.whose !== 'own' || found.get(key)?.readable) continue;
    const at = instant(row.at);
    if (at !== undefined && (at < start || at > end)) continue;
    // An incomplete copy counts as unread only until a complete one turns up.
    const readable =
      at !== undefined &&
      text(row.writer).trim() !== '' &&
      text(row.reviewer).trim() !== '' &&
      typeof row.refused === 'boolean' &&
      typeof row.first === 'boolean';
    found.set(key, { row, readable });
  }
  if (!all.size) return `${heading}<p>Not known: the record has no review rows.</p>`;

  const shown = [...found.values()].filter(({ row }) => !show.firstOnly || row.first !== false);
  const reviews = shown.filter((one) => one.readable).map((one) => one.row);
  const unread = shown.length - reviews.length;
  const left = unread ? ` Not known: ${unread} of ${all.size} review rows were left out.` : '';
  const note = `<p class="note">${show.about}${left}</p>`;
  if (!reviews.length && unread) return heading + note;
  const { heads, body } = build(reviews);
  return heading + table(heads, body, `${show.empty} in the last ${DAYS} days.`) + note;
}

/** Shipru's own first reviews by size, busiest writer first across all sizes. */
export function writers(rows: Json[], now: Date): string {
  const show = {
    title: "How often each writer's work passes its first review",
    about: ALONE,
    firstOnly: true,
    empty: 'No first review',
  } as const;
  return reviewed(rows, now, show, (reviews) => {
    const size = (row: Json) => SIZES.find((one) => one === row.level);
    const columns = reviews.some((row) => size(row) === undefined) ? [...SIZES, undefined] : SIZES;
    const body = [...Map.groupBy(reviews, (row) => text(row.writer))]
      .sort(([, a], [, b]) => b.length - a.length)
      .map(([writer, group]) => {
        const sizes = Map.groupBy(group, size);
        return { cells: [writer, ...columns.map((one) => share(sizes.get(one)))] };
      });
    const heads = ['Writer', ...columns.map((one) => (one ? `Size ${one}` : 'Not rated'))];
    return { heads, body };
  });
}
