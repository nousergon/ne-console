/**
 * Shipru beside Praxis for the week they run side by side: how each job ends, measured the same way for both, and the
 * list of issues each took. A temporary page: it is deleted with its menu line once the comparison is decided. It
 * judges neither tool; a measure a tool does not record reads "not recorded", never a number.
 */
import { type Cell, heading, table, top } from './blocks.ts';
import { html } from './page.ts';
import { PRAXIS_MAX_MS, type Read } from './praxis.ts';
import { clock, fresh, type Json, list, num, text } from './record.ts';

/** Praxis outcomes that end a run, and those that do not yet; any other is counted as not known. */
const PRAXIS_ENDS = new Set(['landed', 'needs_fix', 'failed', 'refused', 'abandoned']);
const PRAXIS_OPEN = new Set(['pending_merge', 'running', 'claimed', '']);
/** Praxis's record holds only its newest runs. */
const PRAXIS_KEPT = 60;

const share = (part: number, whole: number): string => (whole ? `${Math.round((100 * part) / whole)}%` : '–');
/** "owner/repo#N" or "repo#N" (Praxis leaves out its owner) as the issue's address, or no link. */
const issue = (item: string): Cell => {
  const found = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/.exec(item);
  return found
    ? { text: item, href: `https://github.com/${found[1] ?? 'nousergon'}/${found[2]}/issues/${found[3]}` }
    : item;
};

type Side = {
  ended: number;
  alone: number;
  strange: number;
  rows: { tool: string; item: string; how: string; at: string }[];
};

function shipru(
  found: Json,
): Side & { drafts: number | undefined; tries: number | undefined; faults: number | undefined } {
  const all = list(found.rows).filter((row) => row.table === 'issue');
  // Withdrawn issues were taken back by a person, so they are neither a success nor a failure.
  const ended = all.filter((row) => text(row.ended) && text(row.stage) !== 'withdrawn');
  const sum = (key: string): number | undefined =>
    all.every((row) => num(row[key]) !== undefined)
      ? all.reduce((total, row) => total + (num(row[key]) ?? 0), 0)
      : undefined;
  return {
    ended: ended.length,
    alone: ended.filter((row) => row.unaided === true || text(row.stage) === 'already_done').length,
    strange: 0,
    drafts: sum('drafts'),
    tries: sum('tries'),
    faults: sum('our_faults'),
    rows: all.map((row) => ({
      tool: 'Shipru',
      item: text(row.item),
      how: text(row.ended)
        ? `${text(row.stage) || 'ended'}${row.unaided === true ? ', without help' : ''}`
        : `${text(row.stage) || 'open'} (not ended)`,
      at: text(row.taken),
    })),
  };
}

function praxis(found: Json): Side {
  const runs = list(found.rows).filter((row) => row.table === 'run');
  const ended = runs.filter((row) => PRAXIS_ENDS.has(text(row.outcome)));
  return {
    ended: ended.length,
    alone: ended.filter((row) => text(row.outcome) === 'landed').length,
    strange: runs.filter((row) => !PRAXIS_ENDS.has(text(row.outcome)) && !PRAXIS_OPEN.has(text(row.outcome))).length,
    rows: runs.map((row) => ({
      tool: 'Praxis',
      item: text(row.item),
      how: `${text(row.outcome) || 'running'}${text(row.reason) ? `: ${text(row.reason)}` : ''}`,
      at: text(row.started_at),
    })),
  };
}

/** `signoff` is where the test's owner records his agreement and verdict (operator setting); the page links to it. */
export function page(found: Read, signoff: string | undefined, now: Date): string {
  const p = fresh(found.praxis, now, PRAXIS_MAX_MS, 'Praxis record', { rows: 'list' });
  const s = fresh(found.shipru, now, PRAXIS_MAX_MS, 'Shipru record', { rows: 'list' });
  const a = s.problem ? undefined : shipru(s.value);
  const b = p.problem ? undefined : praxis(p.value);
  const ofTool = (side: Side | undefined, word: string): string =>
    side === undefined ? 'not known' : `${share(side.alone, side.ended)} ${word} (${side.alone} of ${side.ended})`;
  const said = `Shipru: ${a ? `${a.ended} issues ended, ${ofTool(a, 'without help')}` : 'not known'}. Praxis: ${b ? `${b.ended} runs ended, ${ofTool(b, 'landed')} in its newest ${PRAXIS_KEPT} runs` : 'not known'}.`;
  const numbers = [
    { label: 'Shipru: issues ended', value: a ? String(a.ended) : '–' },
    {
      label: 'Shipru: finished without help',
      value: a ? share(a.alone, a.ended) : '–',
      note: a ? `${a.alone} of ${a.ended}` : '',
    },
    { label: 'Praxis: runs ended', value: b ? String(b.ended) : '–', note: `its newest ${PRAXIS_KEPT} runs only` },
    { label: 'Praxis: landed', value: b ? share(b.alone, b.ended) : '–', note: b ? `${b.alone} of ${b.ended}` : '' },
  ];
  const missingNote = 'not recorded yet';
  const measures = table(
    ['Measure', 'Shipru', 'Praxis'],
    [
      { cells: ['Ended, and the share finished without help', ofTool(a, 'without help'), ofTool(b, 'landed')] },
      { cells: ['Minutes in each step', missingNote, missingNote] },
      { cells: ['Of those, minutes of the models', missingNote, 'not recorded by Praxis'] },
      { cells: ['Failures by step and cause', missingNote, missingNote] },
      {
        cells: [
          'Drafts, tries and our own faults',
          a?.drafts === undefined
            ? missingNote
            : `${a.drafts} drafts, ${a.tries ?? '–'} tries, ${a.faults ?? '–'} faults`,
          missingNote,
        ],
      },
      {
        cells: [
          'Breakages: main red after a merge, a revert, a merge that should have waited',
          missingNote,
          missingNote,
        ],
      },
      { cells: ['Lines of the checklist built, a setting, missing, left out', missingNote, '–'] },
      ...(b?.strange ? [{ cells: ['Praxis outcomes this page does not know', '–', String(b.strange)] as Cell[] }] : []),
    ],
    'No measure.',
  );
  const issues = table(
    ['Tool', 'Issue', 'How it ended', 'Started'],
    [...(a?.rows ?? []), ...(b?.rows ?? [])]
      .sort((x, y) => y.at.localeCompare(x.at))
      .map((row) => ({ cells: [row.tool, issue(row.item), row.how, row.at ? clock(new Date(row.at)) : '–'] })),
    'Neither record lists an issue.',
  );
  const sign =
    signoff && /^https:\/\//.test(signoff)
      ? `<p>The test owner's agreement and verdict: <a href="${html(signoff)}">recorded here</a>.</p>`
      : '<p>Where the sign-off is recorded is not set.</p>';
  return [
    top(said, 'plain', numbers, { problems: [found.problem, p.problem, s.problem] }),
    sign,
    heading('Side by side'),
    measures,
    heading('Issues, newest first'),
    issues,
  ].join('');
}
