/** How strict each reviewer is: what it refused of Shipru's own changes, first and later reviews apart. */
import { type Json, text } from './record.ts';
import { reviewed, share } from './writers.ts';

/** One row for each reviewer, the one with the most first reviews first. */
export function reviewers(rows: Json[], now: Date): string {
  const show = {
    title: 'How strict each reviewer is',
    about: 'The writers differ from reviewer to reviewer, and the table does not say whether a refusal was right.',
    who: 'reviewer',
    firstOnly: false,
    empty: 'No review',
  } as const;
  return reviewed(rows, now, show, (reviews) => ({
    heads: ['Reviewer', 'First reviews', 'Refused', 'Later reviews', 'Refused'],
    body: [...Map.groupBy(reviews, (row) => text(row.reviewer))]
      .map(([reviewer, group]) => ({
        reviewer,
        first: group.filter((row) => row.first === true),
        later: group.filter((row) => row.first === false),
      }))
      .sort((a, b) => b.first.length - a.first.length)
      .map(({ reviewer, first, later }) => ({
        cells: [reviewer, String(first.length), share(first, true), String(later.length), share(later, true)],
      })),
  }));
}
