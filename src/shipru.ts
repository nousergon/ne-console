/**
 * Shipru, the runner taking over from Praxis: what it landed, what it holds now, what stopped and why, and which models
 * did the work. Reads Shipru's own record; its work in flight is its slice of the Work board. When Praxis retires,
 * Praxis's page goes and this one stays.
 */
import { type Tile, table, top, usd } from './blocks.ts';
import { html } from './page.ts';
import { fresh, type Json, list, num, text } from './record.ts';

/** Shipru writes every few minutes; past an hour its record says nothing about now. */
const MAX_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Why Shipru stopped an issue, what happens next and who does it. A reason this page does not know is named, never
 * guessed.
 */
const NEXT: Record<string, string> = {
  no_agent:
    "No model was free to take it. Shipru's owner checks its model list; the issue is taken again once one is free.",
  out_of_attempts:
    'Every try failed. A person reads its last comment on the issue, then rewrites or splits the issue and marks it ready.',
};

const at = (value: unknown): number | undefined => {
  const moment = Date.parse(text(value));
  return Number.isNaN(moment) ? undefined : moment;
};

export function page(record: Json, work: string, components: string, now: Date): string {
  const read = fresh(record, now, MAX_MS, 'Shipru record', { rows: 'list' });
  const rows = read.problem ? [] : list(read.value.rows);
  const issues = rows.filter((row) => row.table === 'issue');
  const ended = (row: Json, span: number): boolean => {
    const when = at(row.ended);
    return when !== undefined && now.getTime() - when <= span;
  };
  // One row per issue, its latest try: an issue tried three times is one issue, and lands once.
  const latest = new Map<string, Json>();
  for (const row of issues) {
    const seen = latest.get(text(row.item));
    if (!seen || (at(row.taken) ?? 0) >= (at(seen.taken) ?? 0)) latest.set(text(row.item), row);
  }
  const landed = [...latest.values()].filter((row) => text(row.stage) === 'landed' && ended(row, DAY_MS));
  // A withdrawal before any draft was never work, so it is no stop.
  const stopped = [...latest.values()].filter(
    (row) =>
      (text(row.stage) === 'stopped' || (text(row.stage) === 'withdrawn' && (num(row.drafts) ?? 0) > 0)) &&
      ended(row, DAY_MS),
  );
  const open = [...latest.values()].filter((row) => !text(row.ended) && text(row.stage) !== 'ready');
  const waiting = [...latest.values()].filter((row) => !text(row.ended) && text(row.stage) === 'ready');
  const unknown = read.problem ? 'not known' : undefined;
  const numbers: Tile[] = [
    { label: 'Landed, last 24 hours', value: unknown ?? String(landed.length), note: 'merged into main' },
    { label: 'Being worked on now', value: unknown ?? String(open.length), note: 'drafting, checking or in review' },
    { label: 'Waiting to be taken', value: unknown ?? String(waiting.length), note: 'marked ready' },
    {
      label: 'Stopped, last 24 hours',
      value: unknown ?? String(stopped.length),
      note: 'each has its next step below',
      tone: read.problem ? 'unknown' : stopped.length ? 'bad' : 'good',
    },
  ];
  const said = read.problem
    ? "Shipru's work is not known."
    : `Shipru landed ${landed.length} in the last 24 hours; ${open.length} being worked on, ${waiting.length} waiting, ${stopped.length} stopped.`;
  const stops = table(
    ['Issue', 'Stopped', 'Why', 'Next step'],
    [...stopped]
      .sort((a, b) => (at(b.ended) ?? 0) - (at(a.ended) ?? 0))
      .map((row) => {
        const why = text(row.why) || (text(row.stage) === 'withdrawn' ? 'withdrawn after a draft' : 'not recorded');
        return {
          cells: [
            text(row.item).split(':')[0] ?? '',
            text(row.ended).slice(0, 16).replace('T', ' '),
            why.replace(/_/g, ' '),
            NEXT[why] ?? `Not known for "${why}": its last comment on the issue says what went wrong.`,
          ],
          tone: 'bad' as const,
        };
      }),
    read.problem ? 'Not known: see the reason above.' : 'Nothing stopped in the last 24 hours.',
  );
  const models = table(
    ['Model', 'Role', 'Sessions', 'Landed', 'Cost'],
    rows
      .filter((row) => row.table === 'model')
      .map((row) => ({
        cells: [
          text(row.model),
          text(row.role),
          String(num(row.sessions) ?? 0),
          String(num(row.landed) ?? 0),
          usd(num(row.usd)),
        ],
      })),
    read.problem ? 'Not known: see the reason above.' : 'No model ran today.',
  );
  return [
    top(said, 'plain', numbers, { problems: [read.problem] }),
    '<p class="note">Shipru takes issues marked ready, drafts the change, checks it, has it reviewed and merges it. This page shows what it landed, what it holds now and what stopped. How it compares with Praxis on the same issues is on the Shipru vs Praxis page.</p>',
    `<h2>Stopped in the last 24 hours</h2>${stops}`,
    `<h2>Work in flight</h2>${work}`,
    `<h2>Models</h2>${models}`,
    read.problem ? '' : `<p class="note">${html(text(read.value.summary))}</p>`,
    components,
  ].join('');
}
