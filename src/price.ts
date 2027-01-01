import { type Json, num } from './record.ts';

export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export const dollars = (value: number | undefined): string => (value === undefined ? '–' : `$${value.toFixed(2)}`);

function addCount(total: number | undefined, count: unknown, calls: number): number | undefined {
  return total !== undefined && isCount(count) && count <= calls ? total + count : undefined;
}

export function summary(rows: Json[]) {
  let calls = 0;
  let failed: number | undefined = 0;
  let spend = 0;
  let unpriced = 0;
  let hasOutput = false;
  let p95: number | undefined;
  let most = -1;
  for (const row of rows) {
    const count = num(row.calls) ?? 0;
    calls += count;
    const cost = num(row.spend_usd);
    failed = addCount(failed, row.calls_failed, count);
    const priced = cost !== undefined && cost >= 0;
    if (priced) spend += cost;
    // A row can hold a spend and still say that some of its calls have no price.
    const { calls_unpriced: without = 0 } = row;
    if (row.calls_failed !== count) unpriced += priced && isCount(without) && without <= count ? without : count;
    if ((num(row.output_tokens) ?? 0) > 0) hasOutput = true;
    // A p95 can't be added up: the group shows the p95 of its busiest row.
    const latency = num(row.latency_ms_p95);
    if (count > most && latency !== undefined) {
      most = count;
      p95 = latency;
    }
  }
  const plan = unpriced === 0 && spend === 0 && hasOutput;
  const price =
    unpriced === calls
      ? 'not known'
      : unpriced
        ? `${dollars(spend)} + ${unpriced} unpriced`
        : plan
          ? 'on a plan'
          : dollars(spend);
  // A spend that leaves out unpriced calls is no sum to divide.
  return { calls, failed, unpriced, p95, price, plan, spend: unpriced ? undefined : spend };
}

export function checkedSummary(rows: Json[]) {
  return rows.every((row) => isCount(row.calls))
    ? summary(rows)
    : { calls: undefined, failed: undefined, price: 'not known', plan: false, spend: undefined };
}
