/** Models' caller shares count new input and output. Cache reads are shown separately. */
import { heading, table } from './blocks.ts';
import { checkedSummary, isCount } from './price.ts';
import { type Json, text } from './record.ts';
import { isDetail, usageDays } from './router.ts';

export const modelName = (key: string): string => (key === 'unknown' ? 'no model name recorded' : key);

export function modelKey(row: Json) {
  const name = text(row.model);
  return name.replace(/^(?:openai\/(?:responses\/)?|anthropic\/)/, '') || name;
}

function usage(rows: Json[]) {
  let input = 0;
  let cached = 0;
  let output = 0;
  let measured = 0;
  for (const row of rows) {
    const { input_tokens: total, cached_tokens: read, output_tokens: out } = row;
    if (!isCount(total) || !isCount(read) || !isCount(out) || read > total) continue;
    input += total - read;
    cached += read;
    output += out;
    measured++;
  }
  return {
    input,
    cached,
    output,
    tokens: input + output,
    measured,
    missing: measured < rows.length,
  };
}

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

export function callers(all: Json[]): string {
  const days = new Set(usageDays(all).days.slice(-7));
  const recent = all.filter((row) => isDetail(row) && days.has(text(row.day)));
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
        const millions = (value: number) =>
          measured ? `${(value / 1_000_000).toFixed(1)}M${group.missing ? '+' : ''}` : '–';
        return {
          cells: [
            app === 'unknown' ? 'no caller recorded' : app,
            modelName(model),
            String(calls),
            failed === undefined ? '–' : `${failed} (${Math.round((100 * failed) / calls)}%)`,
            millions(group.input),
            millions(group.cached),
            millions(group.output),
            measured && total ? `${Math.round((100 * tokens) / total)}%` : '–',
            price,
          ],
        };
      }),
    );
  return [
    heading(`Who uses which model, last ${days.size} complete day${days.size === 1 ? '' : 's'}`),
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
      recent.length ? 'No caller rows to show.' : 'No caller usage available.',
    ),
    note,
    hidden.length
      ? `<p class="note">${hidden.length} more row${hidden.length === 1 ? '' : 's'} with ${omitted.calls ?? '–'} call${omitted.calls === 1 ? '' : 's'} ${hidden.length === 1 ? 'is' : 'are'} not shown, ${omitted.failed === undefined ? 'how many failed is not known' : `${omitted.failed} of these failed`}.</p>`
      : '',
    missing ? '<p class="note">+ some calls have no token count</p>' : '',
  ].join('');
}
