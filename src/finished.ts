/**
 * What finished work cost over the last seven days, by writer, from Shipru's issue rows. Each row is one try, so an
 * issue tried twice by a writer counts once for that writer and costs both tries.
 */
import { heading, table } from './blocks.ts';
import { dollars, isCount } from './price.ts';
import { instant, type Json, num, text } from './record.ts';

const DAYS = 7;
/** A row in one of these stages has ended, so it must say when. */
const ENDED = new Set(['landed', 'already_done', 'stopped', 'withdrawn']);

/** How many issues the tries are of. A try that names no issue can't be joined to another, so it counts alone. */
const issues = (tries: Json[]): number => new Set(tries.map((row) => text(row.item) || row)).size;

function cells(writer: string, tries: Json[]): string[] {
  const ended = issues(tries);
  const landed = issues(tries.filter((row) => row.stage === 'landed'));
  const unknown = issues(tries.filter((row) => row.unknown_cost !== 0));
  const cost = tries.reduce((total, row) => total + Number(row.usd), 0);
  const each = landed ? dollars(cost / landed) : 'none landed';
  return [
    writer,
    String(ended),
    `${landed} (${Math.round((100 * landed) / ended)}%)`,
    dollars(cost),
    unknown ? `not known: ${unknown} of ${ended} have a part without a price` : each,
  ];
}

/** Every writer's finished work and its cost, busiest writer first; what can't be counted is said below. */
export function finished(rows: Json[], now: Date): string {
  const title = heading(`Finished work and what it cost, last ${DAYS} days`);
  const all = rows.filter((row) => row.table === 'issue');
  if (!all.length) return `${title}<p>Not known: the record has no issue rows.</p>`;
  const end = now.getTime();
  const start = end - DAYS * 86_400_000;
  const counted: Json[] = [];
  const unnamed: Json[] = [];
  let unread = 0;
  for (const row of all) {
    if (!row.ended && !ENDED.has(text(row.stage))) continue;
    const ended = instant(row.ended);
    if (ended !== undefined && (ended < start || ended > end)) continue;
    // A row can lack both, and then each note counts it.
    const named = text(row.writer).trim() !== '';
    const readable = ended !== undefined && (num(row.usd) ?? -1) >= 0 && isCount(row.unknown_cost);
    if (!named) unnamed.push(row);
    if (!readable) unread++;
    if (named && readable) counted.push(row);
  }
  const left = [
    unnamed.length ? `issues that ended without a known writer: ${issues(unnamed)}` : '',
    unread ? `rows with an unreadable time or cost: ${unread}` : '',
  ].filter(Boolean);
  const body = [...Map.groupBy(counted, (row) => text(row.writer))]
    .map(([writer, tries]) => ({ cells: cells(writer, tries), ended: issues(tries) }))
    .sort((a, b) => b.ended - a.ended);
  return [
    title,
    table(
      ['Writer', 'Ended', 'Landed', 'Known cost', 'Cost per landed change'],
      body,
      `No finished work to count in the last ${DAYS} days.`,
    ),
    '<p class="note">The cost includes work that did not land, and every try of an issue.</p>',
    left.length ? `<p class="note">Left out: ${left.join('; ')}.</p>` : '',
  ].join('');
}
