/**
 * Which writer and reviewer pairs Shipru's reviews refuse most: Shipru's `pair` rows, summed over size and complexity
 * and then divided, so a rate is never an average of rates. Own changes and our threads' changes stay apart, and size
 * is a second cut because it changes the picture.
 */
import { pct, table } from './blocks.ts';
import { html } from './page.ts';
import { type Json, num, text } from './record.ts';

/** Fewer first reviews than this say too little to rank a pair. */
export const FEW = 10;
const WHOSE: Record<string, string> = { own: "Shipru's own changes", threads: "Our threads' changes" };

type Sum = {
  writer: string;
  reviewer: string;
  size: string;
  firstRefused: number;
  first: number;
  refused: number;
  all: number;
};

/** A row is counted only when its four counts are whole numbers; any other is left out and reported, never read as 0. */
const COUNTS = ['first_refused', 'first_reviews', 'refused', 'reviews'] as const;
export const whole = (row: Json): boolean =>
  COUNTS.every((name) => {
    const value = num(row[name]);
    return value !== undefined && Number.isInteger(value) && value >= 0;
  });

function sums(rows: Json[], bySize: boolean): Sum[] {
  const found = new Map<string, Sum>();
  for (const row of rows.filter(whole)) {
    const size = bySize ? text(row.size) || 'unknown' : '';
    const key = [text(row.writer), text(row.reviewer), size].join('\u0000');
    const sum = found.get(key) ?? {
      writer: text(row.writer) || '(none)',
      reviewer: text(row.reviewer) || '(none)',
      size,
      firstRefused: 0,
      first: 0,
      refused: 0,
      all: 0,
    };
    sum.firstRefused += Number(row.first_refused);
    sum.first += Number(row.first_reviews);
    sum.refused += Number(row.refused);
    sum.all += Number(row.reviews);
    found.set(key, sum);
  }
  const rate = (sum: Sum): number => (sum.first >= FEW ? sum.firstRefused / sum.first : -1);
  return [...found.values()].sort((a, b) => rate(b) - rate(a) || b.first - a.first);
}

export const share = (part: number, of: number, few: boolean): string =>
  few ? `too few (${part} of ${of})` : of === 0 ? 'no review' : `${pct((100 * part) / of)} (${part} of ${of})`;

function view(rows: Json[], bySize: boolean): string {
  return table(
    [...(bySize ? ['Size (added lines)'] : []), 'Writer', 'Reviewer', 'Refused at first review', 'All reviews refused'],
    sums(rows, bySize).map((sum) => ({
      cells: [
        ...(bySize ? [sum.size] : []),
        sum.writer,
        sum.reviewer,
        share(sum.firstRefused, sum.first, sum.first < FEW),
        share(sum.refused, sum.all, false),
      ],
    })),
    'No review recorded.',
  );
}

/** The section: a table per whose, worst pair first, then the same cut by size. Empty when the record has no pairs. */
export function pairs(rows: Json[]): string {
  const all = rows.filter((row) => row.table === 'pair');
  const found = all.filter(whole);
  const unread = all.length - found.length;
  if (all.length === 0)
    return '<h2>Which writer and reviewer pairs are refused most</h2><p>Not known: the record has no pair rows.</p>';
  const days = num(found[0]?.days);
  const since = text(found[0]?.since).slice(0, 10);
  const groups = [...new Set(found.map((row) => text(row.whose)))].sort();
  const part = (whose: string, bySize: boolean): string =>
    `<h3>${html(WHOSE[whose] ?? whose)}</h3>${view(
      found.filter((row) => text(row.whose) === whose),
      bySize,
    )}`;
  return [
    '<h2>Which writer and reviewer pairs are refused most</h2>',
    `<p class="note">${html(
      `Reviews over the last ${days ?? '?'} days, since ${since || 'an unknown day'}, worst pair first. A low share means a mild reviewer or good work, and this table can't tell which. Under ${FEW} first reviews a pair is too few to rank. Reviews before the milder rule of 12-29 still count here until late January. For our threads the writer is only a family of models.`,
    )}</p>`,
    unread
      ? `<p class="note">${html(`Not known: ${unread} of the ${all.length} pair rows had a missing or broken count and are left out.`)}</p>`
      : '',
    ...groups.map((whose) => part(whose, false)),
    '<h2>The same pairs by size</h2>',
    // A group whose sizes are all unknown would only repeat its table above.
    ...groups
      .filter((whose) => found.some((row) => text(row.whose) === whose && text(row.size) && row.size !== 'unknown'))
      .map((whose) => part(whose, true)),
  ].join('');
}
