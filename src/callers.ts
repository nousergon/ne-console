/** Who uses which model, on the Models page: shares count new input and output. Cache reads are shown separately. */
import { heading, table } from './blocks.ts';
import { checkedSummary, isCount } from './price.ts';
import { type Json, text } from './record.ts';

export function modelKey(row: Json) {
  const name = text(row.model).trim() || 'unknown';
  return name.replace(/^(?:openai\/(?:responses\/)?|anthropic\/)/, '') || name;
}

/** Calls a tracer recorded without a model name sum under "unknown"; the row says so, never reads as a model. */
export const modelName = (key: string): string => (key === 'unknown' ? 'no model name recorded' : key);

function added(counts: unknown[]) {
  const known = counts.filter(isCount);
  return {
    sum: known.reduce((total, count) => total + count, 0),
    measured: known.length > 0,
    missing: known.length < counts.length,
  };
}

/** Each count is added up on its own: a row without one still gives its others, unless they contradict each other. */
export function usage(rows: Json[]) {
  const counts = rows.map(({ input_tokens: all, cached_tokens: cached, output_tokens: output }): Json => {
    if (!isCount(all) || !isCount(cached)) return { all, cached, output };
    return cached > all ? {} : { all, cached, output, fresh: all - cached };
  });
  const all = added(counts.map((row) => row.all));
  const fresh = added(counts.map((row) => row.fresh));
  const cached = added(counts.map((row) => row.cached));
  const output = added(counts.map((row) => row.output));
  return {
    all,
    fresh,
    cached,
    output,
    tokens: fresh.sum + output.sum,
    measured: fresh.measured || output.measured,
    missing: fresh.missing || output.missing,
  };
}

export const millions = ({ sum, measured, missing }: ReturnType<typeof added>): string =>
  measured ? `${(sum / 1_000_000).toFixed(1)}M${missing ? '+' : ''}` : '–';
export const failures = (failed: number | undefined, calls: number | undefined): string =>
  failed === undefined || !calls ? '–' : `${failed} (${Math.round((100 * failed) / calls)}%)`;
export const UNCOUNTED = '<p class="note">+ some calls have no token count</p>';

const caller = (row: Json) => text(row.app).trim() || 'unknown';

export function splitProbes(rows: Json[]) {
  const split = Map.groupBy(rows, (row) => caller(row) === 'probe');
  const probes = split.get(true) ?? [];
  const tests = checkedSummary(probes);
  const tested = new Set(probes.map(modelKey)).size;
  const note = probes.length
    ? `<p class="note">Test calls: ${tests.calls ?? '–'} on ${tested} model${tested === 1 ? '' : 's'}, ${tests.failed === undefined ? 'how many failed is not known' : `${tests.failed} failed`}.</p>`
    : '';
  return { work: split.get(false) ?? [], note };
}

/** `recent`: the rows of the days that `period` names. `problem`: why some or all are missing. */
export function callers(recent: Json[], period: string, problem: string | undefined): string {
  const { work, note } = splitProbes(recent);
  let missing = false;
  const hidden: Json[][] = [];
  const models = [...Map.groupBy(work, modelKey)].map(([model, rows]) => {
    let total = 0;
    const groups = [...Map.groupBy(rows, caller)].flatMap(([app, rows]) => {
      const used = usage(rows);
      total += used.tokens;
      missing ||= used.missing;
      const { calls, failed, price } = checkedSummary(rows);
      if (calls === undefined || calls < 10) {
        hidden.push(rows);
        return [];
      }
      return [{ app, ...used, calls, failed, price }];
    });
    return { model, groups: groups.sort((a, b) => b.tokens - a.tokens), total };
  });
  const omitted = checkedSummary(hidden.flat());
  const rows = models
    .sort((a, b) => b.total - a.total)
    .flatMap(({ model, groups, total }) =>
      groups.map((group) => {
        const { app, measured, tokens, calls, failed, price } = group;
        return {
          cells: [
            app === 'unknown' ? 'no caller recorded' : app,
            modelName(model),
            String(calls),
            failures(failed, calls),
            millions(group.fresh),
            millions(group.cached),
            millions(group.output),
            measured && total ? `${Math.round((100 * tokens) / total)}%` : '–',
            price,
          ],
        };
      }),
    );
  return [
    heading(`Who uses which model, ${period}`),
    table(
      [
        'Caller',
        'Model',
        'Calls',
        'Failed',
        'New input',
        'Read from cache',
        'Output',
        "Share of this model's tokens",
        'Spend',
      ],
      rows,
      recent.length ? 'No caller rows to show.' : problem ? `Not known: ${problem}` : 'No caller usage available.',
    ),
    note,
    hidden.length
      ? `<p class="note">${hidden.length} more row${hidden.length === 1 ? '' : 's'} with ${omitted.calls ?? '–'} call${omitted.calls === 1 ? '' : 's'} ${hidden.length === 1 ? 'is' : 'are'} not shown, ${omitted.failed === undefined ? 'how many failed is not known' : `${omitted.failed} of these failed`}.</p>`
      : '',
    missing ? UNCOUNTED : '',
  ].join('');
}
