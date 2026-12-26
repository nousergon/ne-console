/**
 * Gen, the Slack teammate: is it answering, did its newest build pass its conversation tests, is that build live,
 * is its memory backed up, and how much it costs to run. Reads Gen's own checks, its test record and the model
 * usage table.
 */
import { ago, checks, dayAge, type Signal, type Tile, type Tone, table, top, worst } from './blocks.ts';
import { line } from './chart.ts';
import { dayBehind, fresh, type Json, list, num, object, text, verdictOf } from './record.ts';
import { USAGE } from './router.ts';
import type { S3 } from './s3.ts';

/** Gen's checks, in the order the page lists them. */
export const CHECKS = ['gen_health', 'agent-slot-gen', 'agent-swap-gen', 'gen_deploy', 'gen_state_backup'] as const;
/** The newest build's conversation tests. */
export const TESTS = 'ops/checks/agent-slot-gen/record.json';
/** Gen's calls in the usage table. */
const PROGRAM = 'gen';
/** The newest build is tested within hours of a commit; a record older than this is not about it. */
const TESTS_MAX_MS = 2 * 86_400_000;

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

export function page(found: Read, components: string, now: Date, work = ''): string {
  const check = (id: string): Json => found.checks.find((one) => one.id === id)?.found ?? {};
  // A missing or out-of-date health record is not known, never 'answering' and never 'not answering'.
  const state = verdictOf(check('gen_health'), now);
  const health = state === 'unknown' ? '' : state;
  const healthy = state === 'ok';
  const answering = state === 'unknown' ? 'not known' : healthy ? 'yes' : 'check failed';
  // An old test record says nothing about the newest build.
  const testRecord = fresh(found.tests, now, TESTS_MAX_MS, 'test record', { cases: 'list' });
  const cases = list(testRecord.value.cases);
  const passed = cases.filter((one) => one.passed === true).length;
  const failing = cases.filter((one) => one.passed !== true);
  const swap = check('agent-swap-gen');
  const swapState = verdictOf(swap, now);
  const live = swapState === 'ok';
  const backedUp = verdictOf(check('gen_state_backup'), now) === 'ok';
  // Every check the page lists counts, each on its own; a failed swap or backup is bad, not merely unknown.
  const tone: Tone = worst(
    !cases.length ? 'unknown' : failing.length ? 'bad' : 'good',
    ...found.checks.map(({ found: one }): Tone => {
      const said = verdictOf(one, now);
      return said === 'ok' ? 'good' : said;
    }),
    found.checks.length === CHECKS.length ? 'good' : 'unknown',
  );
  const said = [
    health === ''
      ? 'whether Gen is answering is not known'
      : healthy
        ? 'Gen is answering'
        : // A check killed before it judged anything says nothing about Gen itself: said so, not quoted raw.
          /killed before publishing|exit_status=/.test(text(check('gen_health').summary))
          ? "Gen's health check itself crashed before it could answer, so whether Gen is answering is not known"
          : `Gen's health check failed: ${text(check('gen_health').summary) || 'no reason given'}`,
    cases.length
      ? `its newest build passed ${passed} of ${cases.length} conversation tests`
      : testRecord.problem
        ? 'whether its newest build passes its conversation tests is not known'
        : 'its newest build has no conversation tests',
    live
      ? 'the newest passing build is live'
      : swapState === 'unknown'
        ? 'whether the newest build is live is not known'
        : `the newest build is not live: ${text(swap.summary) || 'no reason given'}`,
    backedUp ? 'its memory was backed up in the last two days' : 'its memory backup is late or not known',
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
      note: `build ${text(testRecord.value.ops_sha).slice(0, 12) || 'newest'}, tested ${ago(text(testRecord.value.ran_at), now)}; target all`,
      tone: !cases.length ? 'unknown' : failing.length ? 'bad' : 'good',
    },
    {
      label: 'Newest build live',
      value: live ? 'yes' : swapState === 'unknown' ? 'not known' : 'no',
      note: swapState === 'unknown' ? 'the release check is missing or out of date' : text(swap.summary),
      tone: live ? 'good' : 'unknown',
    },
    {
      label: 'Calls a day',
      value: last ? String(last.calls) : '–',
      note: last ? `$${last.spend.toFixed(2)}; figures for ${dayAge(last.day, now)}` : 'no usage recorded',
      // An old newest day is not a figure for now.
      tone: last === undefined || dayBehind(last.day, now) ? 'unknown' : 'plain',
    },
  ];
  const chart = line('Gen’s model calls by day', [
    { name: 'Calls', points: perDay.map((row) => [row.day, row.calls]) },
  ]);
  const tests = table(
    ['Test', 'Where', 'Passed', 'Seconds', 'Why it failed'],
    // Passing tests are counted in the tile; only a failing one needs its row.
    failing.map((one) => ({
      cells: [
        text(one.case),
        text(one.audience) === 'dm' ? 'direct message' : 'channel mention',
        one.passed === true ? 'yes' : 'no',
        String(num(one.seconds) ?? '–'),
        // The checks that failed come first, since they decide the result; the wording notes follow and block nothing.
        [
          (Array.isArray(one.failed) ? one.failed.map(text) : []).filter(Boolean).join(', '),
          (Array.isArray(one.reasons) ? one.reasons.map(text) : []).filter(Boolean).join(', '),
        ]
          .map((part, index) => (part ? (index ? `notes: ${part}` : `failed: ${part}`) : ''))
          .filter(Boolean)
          .join('; '),
      ],
      tone: one.passed === true ? ('good' as const) : ('bad' as const),
    })),
    testRecord.problem ?? (cases.length ? `All ${cases.length} passed.` : 'No conversation tests on the newest build.'),
  );
  return [
    top(`${said}.`, tone, numbers, {
      signals: found.checks.map(({ id, found: one }): Signal => {
        const state = verdictOf(one, now);
        return [text(one.label) || id, state === 'ok' ? 'good' : state];
      }),
    }),
    '<p class="note">Gen, the Slack teammate: whether it answers, whether its newest build passed its conversation tests and is live, its memory backup, and what its model calls cost.</p>',
    `<div class="charts">${chart}</div>`,
    `<h2>Conversation tests that failed on the newest build</h2>${tests}`,
    work ? `<h2>Gen's work in flight</h2>${work}` : '',
    `<h2>Gen's checks</h2>${checks(found.checks, now)}`,
    components,
  ].join('');
}
