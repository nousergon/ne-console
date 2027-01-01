/**
 * Router: how many model calls went out, for which program, on which model, how fast and at what cost, and which
 * routes cannot be used. Reads the daily usage table (the router's own log), its daily verdict
 * and the funded-routes check.
 */
import { heading, type Tile, type Tone, table, top, usageDay, usageEnd, verdict } from './blocks.ts';
import { callers } from './callers.ts';
import { line } from './chart.ts';
import { DAILY_MAX_MS, type Json, json, list, num, object, stale, text, verdictOf } from './record.ts';
import type { S3 } from './s3.ts';

export const USAGE = 'ops/checks/llm_usage/table.json';
export const DAILY = 'ops/checks/llm_usage_daily/latest.json';
export const FUNDED = 'ops/checks/router-funded-depth/latest.json';
/** Calls no program owns are calls nobody can be asked about; past this share the gap needs closing. */
export const UNATTRIBUTED_LIMIT_PCT = 10;
const MODELS_SHOWN = 12;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type Read = { rows: Json[]; written?: string; daily: Json; funded: Json; problem?: string };

export async function read(s3: S3 | undefined): Promise<Read> {
  if (s3 === undefined) return { rows: [], daily: {}, funded: {}, problem: 'No records bucket is set.' };
  const [usage, daily, funded] = await Promise.all([json(s3, USAGE), json(s3, DAILY), json(s3, FUNDED)]);
  const rows = list(usage.rows);
  const written = text(usage.generated_utc);
  return rows.length
    ? { rows, written, daily, funded }
    : { rows, written, daily, funded, problem: 'The model usage table could not be read.' };
}

const seconds = (ms: number | undefined): string => (ms === undefined ? '–' : `${(ms / 1000).toFixed(1)} s`);
const dollars = (value: number | undefined): string => (value === undefined ? '–' : `$${value.toFixed(2)}`);

function addCount(total: number | undefined, count: unknown, calls: number): number | undefined {
  const n = num(count);
  return total !== undefined && n !== undefined && Number.isSafeInteger(n) && n >= 0 && n <= calls
    ? total + n
    : undefined;
}

const modelName = (key: string): string => (key === 'unknown' ? 'no model name recorded' : key);

function summary(rows: Json[]) {
  let calls = 0;
  let failed: number | undefined = 0;
  let spend = 0;
  let unpriced: number | undefined = 0;
  let p95: number | undefined;
  let most = -1;
  for (const row of rows) {
    const count = num(row.calls) ?? 0;
    calls += count;
    const cost = num(row.spend_usd);
    failed = addCount(failed, row.calls_failed, count);
    const missing = row.calls_unpriced ?? (cost === undefined ? count : 0);
    unpriced = addCount(unpriced, missing, count);
    if (cost !== undefined) spend += cost;
    else if (missing !== count) unpriced = undefined;
    // A p95 can't be added up: the group shows the p95 of its busiest row.
    const latency = num(row.latency_ms_p95);
    if (count > most && latency !== undefined) {
      most = count;
      p95 = latency;
    }
  }
  const price =
    unpriced === undefined || unpriced === calls
      ? 'not known'
      : dollars(spend) + (unpriced ? ` + ${unpriced} unpriced` : '');
  return { calls, failed, spend, unpriced, p95, price };
}

function sum(rows: Json[], by: string) {
  return [...Map.groupBy(rows, (row) => text(row[by]))]
    .map(([key, group]) => ({ key, ...summary(group) }))
    .sort((a, b) => b.calls - a.calls);
}

export function page(found: Read, components: string, now: Date): string {
  if (found.problem) return verdict(found.problem, 'unknown');
  // The usage table is written once a day; the routes check names its cadence.
  // An old table is not used: its numbers read as not known, with the reason shown.
  const usageStale = stale({ generated_utc: found.written }, now, DAILY_MAX_MS, 'model usage table');
  const rows = usageStale ? [] : found.rows;
  const routesKnown = verdictOf(found.funded, now) !== 'unknown';
  // Only rows whose day is a real date are used: the day is shown and does date arithmetic.
  const totals = rows
    .filter(
      (row) =>
        row.model === 'ALL' &&
        row.source === 'ALL' &&
        row.category === 'ALL' &&
        DAY.test(text(row.day)) &&
        !Number.isNaN(Date.parse(text(row.day))),
    )
    .sort((a, b) => text(a.day).localeCompare(text(b.day)));
  const complete = totals.filter((row) => row.state === 'complete');
  const days = [...new Set(complete.map((row) => text(row.day)))];
  const latest = complete.at(-1) ?? {};
  const day = text(latest.day);
  const weekBefore = day ? new Date(Date.parse(`${day}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10) : '';
  const weekAgo = day ? totals.find((row) => row.day === weekBefore) : undefined;
  // Only the per-source rows: a total across sources would count every call twice.
  const details = rows.filter((row) => row.model !== 'ALL' && row.category !== 'ALL' && row.source !== 'ALL');
  const detail = details.filter((row) => day && row.day === day);
  const programs = sum(detail, 'category');
  const models = sum(detail, 'model').filter((row) => row.calls > 0);
  const calls = num(latest.calls);
  const unattributed = programs.find((row) => row.key === 'unattributed')?.calls ?? 0;
  const unattributedPct = calls ? (100 * unattributed) / calls : undefined;
  const failed = num(latest.calls_failed);
  const over = unattributedPct !== undefined && unattributedPct > UNATTRIBUTED_LIMIT_PCT;
  const coverage = routesKnown ? object(found.funded.coverage) : {};
  const unfunded = routesKnown ? list(found.funded.findings) : [];
  // Fewer routes work than are owed: known only when both counts are there, never by reading a missing one as zero.
  const short =
    num(coverage.ok) !== undefined &&
    num(coverage.owed) !== undefined &&
    (num(coverage.ok) ?? 0) < (num(coverage.owed) ?? 0);
  const dailyOk = verdictOf(found.daily, now) === 'ok';
  const todayUtc = now.toISOString().slice(0, 10);
  const yesterdayUtc = new Date(Date.parse(`${todayUtc}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const windowStart = new Date(Date.parse(`${yesterdayUtc}T00:00:00Z`) - 13 * 86_400_000).toISOString().slice(0, 10);
  const completeDays = days.filter((date) => date >= windowStart && date <= yesterdayUtc).length;
  // A routes check that says bad is bad, with or without the findings that name the routes.
  const routesBad = verdictOf(found.funded, now) === 'bad';
  const tone: Tone =
    over || routesBad || short || verdictOf(found.daily, now) === 'bad'
      ? 'bad'
      : unfunded.length || !dailyOk || calls === undefined || unattributedPct === undefined || !routesKnown
        ? 'unknown'
        : 'good';
  const change = (now: number | undefined, then: number | undefined): string =>
    now === undefined || then === undefined || then === 0
      ? 'no week-ago day'
      : `${now >= then ? '+' : ''}${Math.round((100 * (now - then)) / then)}% on a week ago`;
  const said = `${day ? `Figures for ${usageDay(latest, now).said}: ${calls ?? '–'} model calls cost ${dollars(num(latest.spend_usd))}; ${unattributedPct === undefined ? '–' : Math.round(unattributedPct)}% belong to no program` : 'No current complete day of model calls'}; ${num(coverage.ok) ?? '–'} of ${num(coverage.owed) ?? '–'} routes can be used${dailyOk ? '' : `; the daily count is behind: ${text(found.daily.summary)}`}.`;
  const numbers: Tile[] = [
    {
      label: 'Model calls',
      value: calls === undefined ? '–' : String(calls),
      note: change(calls, num(weekAgo?.calls)),
      ...(calls === undefined ? { tone: 'unknown' as const } : {}),
    },
    {
      label: 'Spend',
      value: dollars(num(latest.spend_usd)),
      note: `${change(num(latest.spend_usd), num(weekAgo?.spend_usd))}; ${num(latest.calls_unpriced) ?? '–'} calls unpriced`,
    },
    {
      label: 'Slowest 5% take over',
      value: seconds(num(latest.latency_ms_p95)),
      note: `half take under ${seconds(num(latest.latency_ms_p50))}`,
    },
    {
      label: 'Complete days, last 14',
      value: usageStale ? '–' : `${completeDays} of 14`,
      tone: !usageStale && completeDays === 14 ? 'plain' : 'unknown',
    },
    {
      label: 'Calls that belong to no program',
      value: unattributedPct === undefined ? '–' : `${Math.round(unattributedPct)}%`,
      note: `limit ${UNATTRIBUTED_LIMIT_PCT}%; ${failed ?? '–'} calls failed`,
      tone: unattributedPct === undefined ? 'unknown' : over ? 'bad' : 'good',
    },
    {
      label: 'Routes that can be used',
      value: `${num(coverage.ok) ?? '–'} of ${num(coverage.owed) ?? '–'}`,
      note:
        num(coverage.owed) === undefined
          ? 'the routes check could not be read'
          : unfunded.length
            ? `${unfunded.length} unfunded or cooled down`
            : routesBad
              ? `not ok: ${text(found.funded.summary) || 'no reason given'}`
              : 'all funded',
      // Bad when the check says so or fewer routes work than are owed, findings or not.
      tone:
        routesBad || short
          ? 'bad'
          : unfunded.length || !routesKnown || num(coverage.ok) === undefined || num(coverage.owed) === undefined
            ? 'unknown'
            : 'good',
    },
  ];
  const chart = line('Model calls by day (days end at 7 PM PT)', [
    { name: 'All calls', points: totals.map((row) => [usageEnd(row), num(row.calls) ?? 0]) },
    {
      name: 'Through the router',
      points: rows
        .filter((row) => row.model === 'ALL' && row.source === 'router' && row.category === 'ALL')
        .sort((a, b) => text(a.day).localeCompare(text(b.day)))
        .map((row) => [usageEnd(row), num(row.calls) ?? 0]),
    },
  ]);
  const spend = line('Spend by day, in dollars (days end at 7 PM PT)', [
    { name: 'Spend', points: totals.map((row) => [usageEnd(row), num(row.spend_usd) ?? 0]) },
  ]);
  const byKind = table(
    ['Kind of work', 'Calls', 'Spend', 'Unpriced calls', 'Slowest 5%'],
    programs.map((row) => ({
      cells: [row.key, String(row.calls), dollars(row.spend), String(row.unpriced ?? 'not known'), seconds(row.p95)],
      ...(row.key === 'unattributed' && over ? { tone: 'bad' as const } : {}),
    })),
    'No calls on that day.',
  );
  const byModel = table(
    ['Model', 'Calls', 'Failed', 'Spend', 'Slowest 5%'],
    models.slice(0, MODELS_SHOWN).map((row) => ({
      // Calls a tracer recorded without a model name sum under "unknown"; the row says so, never reads as a model.
      cells: [
        modelName(row.key),
        String(row.calls),
        row.failed === undefined ? 'not known' : `${row.failed} of ${row.calls}`,
        row.price,
        seconds(row.p95),
      ],
      ...(row.calls >= 5 && row.failed === row.calls ? { tone: 'bad' as const } : {}),
    })),
    'No calls on that day.',
  );
  const hidden = models.slice(MODELS_SHOWN);
  const hiddenCalls = hidden.reduce((total, row) => total + row.calls, 0);
  const hiddenFailed = hidden.reduce<number | undefined>((total, row) => addCount(total, row.failed, row.calls), 0);
  const routes = table(
    ['Route', 'Why it cannot be used'],
    unfunded.map((row) => ({ cells: [text(row.key), text(row.detail)], tone: 'unknown' as const })),
    routesBad || short
      ? `Fewer routes work than are owed, and the check names none of them: ${text(found.funded.summary) || 'no reason given'}.`
      : routesKnown
        ? 'Every route can be used.'
        : 'The routes check is missing or out of date, so which routes work is not known.',
  );
  return [
    top(said, tone, numbers, {
      problems: [usageStale, routesKnown ? undefined : 'The routes check is missing or out of date.'],
    }),
    '<p class="note">The model router, which every program sends its model calls through: calls by caller, kind of work and model, how fast they answer, what they cost, and routes that cannot be used now.</p>',
    `<div class="charts">${chart}${spend}</div>`,
    callers(details, days, modelName, summary),
    heading(`By kind of work, ${day ? usageDay(latest, now).said : 'no current day'}`),
    byKind,
    heading(`By model, ${day ? usageDay(latest, now).said : 'no current day'}`),
    byModel,
    hidden.length
      ? `<p class="note">${hidden.length} more model${hidden.length === 1 ? '' : 's'} with ${hiddenCalls} call${hiddenCalls === 1 ? '' : 's'} ${hidden.length === 1 ? 'is' : 'are'} not shown, ${hiddenFailed === undefined ? 'how many failed is not known' : `${hiddenFailed} of these failed`}.</p>`
      : '',
    `<h2>Routes that cannot be used</h2>${routes}`,
    components,
  ].join('');
}
