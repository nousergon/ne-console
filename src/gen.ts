/**
 * Gen, the Slack teammate: is it answering, did its newest build pass its conversation tests, is that build live,
 * is its memory backed up, and how much it costs to run. Reads Gen's own checks, its test record and the model
 * usage table.
 */
import { ago, checks, type Tile, type Tone, table, tiles, verdict } from './blocks.ts';
import { line } from './chart.ts';
import { type Json, list, num, object, text } from './record.ts';
import { USAGE } from './router.ts';
import type { S3 } from './s3.ts';

/** Gen's checks, in the order the page lists them. */
export const CHECKS = ['gen_health', 'agent-slot-gen', 'agent-swap-gen', 'gen_deploy', 'gen_state_backup'] as const;
/** The newest build's conversation tests. */
export const TESTS = 'ops/checks/agent-slot-gen/record.json';
/** Gen's calls in the usage table. */
const PROGRAM = 'gen';

export type Read = { checks: { id: string; found: Json }[]; tests: Json; usage: Json[] };

const json = async (s3: S3, key: string): Promise<Json> => {
  try {
    return object(JSON.parse(await s3.get(key)));
  } catch {
    return {};
  }
};

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { checks: [], tests: {}, usage: [] };
  const [tests, usage, ...found] = await Promise.all([
    json(s3, TESTS),
    json(s3, USAGE),
    ...CHECKS.map((id) => json(s3, `ops/checks/${id}/latest.json`)),
  ]);
  return {
    checks: CHECKS.map((id, at) => ({ id, found: found[at] ?? {} })),
    tests,
    usage: list(usage.rows).filter((row) => row.category === PROGRAM),
  };
}

export function page(found: Read, components: string, now: Date): string {
  const check = (id: string): Json => found.checks.find((one) => one.id === id)?.found ?? {};
  const health = text(check('gen_health').status);
  const healthy = health === 'ok';
  // No health record is not known, never 'not answering' and never 'answering'.
  const answering = health === '' ? 'not known' : healthy ? 'yes' : 'no';
  const cases = list(found.tests.cases);
  const passed = cases.filter((one) => one.passed === true).length;
  const failing = cases.filter((one) => one.passed !== true);
  const swap = check('agent-swap-gen');
  const live = text(swap.status) === 'ok';
  const backup = check('gen_state_backup');
  const backedUp = text(backup.status) === 'ok' && now.getTime() - Date.parse(text(backup.ran_at)) < 30 * 3_600_000;
  const tone: Tone =
    health === '' ? 'unknown' : !healthy ? 'bad' : failing.length || !live || !backedUp ? 'unknown' : 'good';
  const said = [
    health === '' ? 'whether Gen is answering is not known' : healthy ? 'Gen is answering' : 'Gen is not answering',
    cases.length
      ? `its newest build passed ${passed} of ${cases.length} conversation tests`
      : 'its newest build has no test record',
    live ? 'the newest passing build is live' : `the newest build is not live: ${text(swap.summary) || 'no record'}`,
    backedUp ? 'its memory was backed up today' : 'its memory backup is late',
  ].join('; ');
  const days = [...new Set(found.usage.map((row) => text(row.day)))].sort();
  const perDay = days.map((day) => {
    const rows = found.usage.filter((row) => row.day === day);
    return {
      day,
      calls: rows.reduce((sum, row) => sum + (num(row.calls) ?? 0), 0),
      spend: rows.reduce((sum, row) => sum + (num(row.spend_usd) ?? 0), 0),
    };
  });
  const last = perDay.at(-1);
  const numbers: Tile[] = [
    {
      label: 'Answering',
      value: answering,
      note: `checked ${ago(text(check('gen_health').ran_at), now)}`,
      tone: health === '' ? 'unknown' : healthy ? 'good' : 'bad',
    },
    {
      label: 'Conversation tests passed',
      value: cases.length ? `${passed} of ${cases.length}` : '–',
      note: `build ${text(found.tests.ops_sha).slice(0, 12) || 'newest'}, tested ${ago(text(found.tests.ran_at), now)}; target all`,
      tone: !cases.length ? 'unknown' : failing.length ? 'bad' : 'good',
    },
    {
      label: 'Newest build live',
      value: live ? 'yes' : 'no',
      note: text(check('gen_deploy').summary),
      tone: live ? 'good' : 'unknown',
    },
    {
      label: 'Calls a day',
      value: last ? String(last.calls) : '–',
      note: last ? `$${last.spend.toFixed(2)} on ${last.day}` : 'no usage recorded',
    },
  ];
  const chart = line('Gen’s model calls by day', [
    { name: 'Calls', points: perDay.map((row) => [row.day, row.calls]) },
  ]);
  const tests = table(
    ['Test', 'Where', 'Passed', 'Seconds', 'Why it failed'],
    [...failing, ...cases.filter((one) => one.passed === true)].map((one) => ({
      cells: [
        text(one.case),
        text(one.audience) === 'dm' ? 'direct message' : 'channel mention',
        one.passed === true ? 'yes' : 'no',
        String(num(one.seconds) ?? '–'),
        (Array.isArray(one.reasons) ? one.reasons.map(text) : []).filter(Boolean).join('; '),
      ],
      tone: one.passed === true ? ('good' as const) : ('bad' as const),
    })),
    'No test record.',
  );
  return [
    verdict(`${said}.`, tone),
    tiles(numbers),
    `<div class="charts">${chart}</div>`,
    `<h2>Conversation tests on the newest build</h2>${tests}`,
    `<h2>Gen's checks</h2>${checks(found.checks, now)}`,
    `<h2>Components</h2>${components}`,
  ].join('');
}
