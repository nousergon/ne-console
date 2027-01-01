/** Each Slack agent's checks, newest build's conversation tests and model usage. */
import { ago, checks, type Signal, type Tile, type Tone, table, top, usageDay, usageEnd, worst } from './blocks.ts';
import { line } from './chart.ts';
import { leads } from './leads.ts';
import { fresh, instant, type Json, json, list, num, text, verdictOf } from './record.ts';
import { USAGE } from './router.ts';
import type { S3 } from './s3.ts';
import { GEN_LEADS } from './work.ts';

export const AGENTS = [
  { slug: 'gen', title: 'Gen', role: 'the Slack teammate' },
  { slug: 'neo', title: 'Neo', role: 'the data scientist in Slack' },
] as const;
type Agent = (typeof AGENTS)[number];

function ids(agent: string) {
  return {
    health: `${agent}_health`,
    slot: `agent-slot-${agent}`,
    swap: `agent-swap-${agent}`,
    deploy: `${agent}_deploy`,
    backup: `${agent}_state_backup`,
  };
}

/** The newest build is tested within hours of a commit; a record older than this is not about it. */
const TESTS_MAX_MS = 2 * 86_400_000;

export type Read = { checks: { id: string; found: Json }[]; tests: Json; usage: Json[]; leads?: Json };

export async function read(s3: S3 | undefined, agent: Agent): Promise<Read> {
  const keys = ids(agent.slug);
  const checks = Object.values(keys);
  const [tests, usage, runs, ...found] = await Promise.all([
    json(s3, `ops/checks/${keys.slot}/record.json`),
    json(s3, USAGE),
    json(s3, agent.slug === 'gen' ? GEN_LEADS : undefined),
    ...checks.map((id) => json(s3, `ops/checks/${id}/latest.json`)),
  ]);
  return {
    checks: checks.map((id, at) => ({ id, found: found[at] ?? {} })),
    tests,
    leads: runs,
    usage: list(usage.rows).filter(
      (row) =>
        (row.app ?? row.category) === agent.slug &&
        row.model !== 'ALL' &&
        row.category !== 'ALL' &&
        row.source !== 'ALL' &&
        instant(`${text(row.day)}T00:00:00Z`) !== undefined,
    ),
  };
}

function totals(rows: Json[]) {
  let calls: number | undefined = 0;
  let failed: number | undefined = 0;
  let spend: number | undefined = 0;
  for (const row of rows) {
    const count = num(row.calls);
    const failures = num(row.calls_failed);
    const cost = num(row.spend_usd);
    if (count === undefined || !Number.isSafeInteger(count) || count < 0) calls = undefined;
    else if (calls !== undefined) calls += count;
    if (failures === undefined || !Number.isSafeInteger(failures) || failures < 0 || failures > (count ?? -1))
      failed = undefined;
    else if (failed !== undefined) failed += failures;
    if (cost === undefined) spend = undefined;
    else if (spend !== undefined) spend += cost;
  }
  return { calls, failed, spend: spend === undefined ? 'not known' : `$${spend.toFixed(2)}` };
}

export function page({ slug, title, role }: Agent, found: Read, components: string, now: Date, work = ''): string {
  const keys = ids(slug);
  const check = (id: string): Json => found.checks.find((one) => one.id === id)?.found ?? {};
  // A missing or out-of-date health record is not known, never 'answering' and never 'not answering'.
  const state = verdictOf(check(keys.health), now);
  const health = state === 'unknown' ? '' : state;
  const healthy = state === 'ok';
  const answering = state === 'unknown' ? 'not known' : healthy ? 'yes' : 'check failed';
  // An old test record says nothing about the newest build.
  const testRecord = fresh(found.tests, now, TESTS_MAX_MS, 'test record', { cases: 'list' });
  const cases = list(testRecord.value.cases);
  const passed = cases.filter((one) => one.passed === true).length;
  const failing = cases.filter((one) => one.passed !== true);
  const swap = check(keys.swap);
  const swapState = verdictOf(swap, now);
  const live = swapState === 'ok';
  const backedUp = verdictOf(check(keys.backup), now) === 'ok';
  // Every check the page lists counts, each on its own; a failed swap or backup is bad, not merely unknown.
  const tone: Tone = worst(
    !cases.length ? 'unknown' : failing.length ? 'bad' : 'good',
    ...found.checks.map(({ found: one }): Tone => {
      const said = verdictOf(one, now);
      return said === 'ok' ? 'good' : said;
    }),
    found.checks.length === Object.keys(keys).length ? 'good' : 'unknown',
  );
  const said = [
    health === ''
      ? `whether ${title} is answering is not known`
      : healthy
        ? `${title} is answering`
        : // A check killed before it judged anything says nothing about the agent itself.
          /killed before publishing|exit_status=/.test(text(check(keys.health).summary))
          ? `${title}'s health check itself crashed before it could answer, so whether ${title} is answering is not known`
          : `${title}'s health check failed: ${text(check(keys.health).summary) || 'no reason given'}`,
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
  const perDay = [...Map.groupBy(found.usage, (row) => text(row.day))]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, rows]) => ({ rows, row: rows[0] ?? {}, ...totals(rows) }));
  const last = perDay.at(-1);
  const numbers: Tile[] = [
    {
      label: 'Answering',
      value: answering,
      note: `checked ${ago(text(check(keys.health).ran_at), now)}`,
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
      value: String(last?.calls ?? '–'),
      note: last ? `${last.spend}; figures for ${usageDay(last.row, now).said}` : 'no usage recorded',
      // A late newest day is not a figure for now.
      tone: last?.calls === undefined || usageDay(last.row, now).late ? 'unknown' : 'plain',
    },
  ];
  const chart = line(`${title}’s model calls by day (days end at 7 PM PT)`, [
    {
      name: 'Calls',
      points: perDay.flatMap(({ row, calls }) => (calls === undefined ? [] : [[usageEnd(row), calls]])),
    },
  ]);
  const byKind = table(
    ['Kind of work', 'Calls', 'Failed', 'Spend'],
    [...Map.groupBy(last?.rows ?? [], (row) => text(row.category) || 'not known')]
      .map(([kind, rows]) => ({ kind, ...totals(rows) }))
      .sort((a, b) => (b.calls ?? -1) - (a.calls ?? -1))
      .map(({ kind, calls, failed, spend }) => ({
        cells: [kind, String(calls ?? 'not known'), String(failed ?? 'not known'), spend],
      })),
    'No usage recorded.',
  );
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
    `<p class="note">${title}, ${role}: whether it answers, whether its newest build passed its conversation tests and is live, its memory backup, and what its model calls cost.</p>`,
    `<div class="charts">${chart}</div>`,
    `<h2>Calls by kind of work</h2>${byKind}`,
    `<h2>Conversation tests that failed on the newest build</h2>${tests}`,
    work ? `<h2>${title}'s work in flight</h2>${work}` : '',
    slug === 'gen' ? leads(found.leads, now) : '',
    `<h2>${title}'s checks</h2>${checks(found.checks, now)}`,
    components,
  ].join('');
}
