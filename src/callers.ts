/** Router's caller shares count new input and output. Cache reads are shown separately. */
import { heading, table } from './blocks.ts';
import { type Json, num, text } from './record.ts';

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function usage(app: string, rows: Json[]) {
  let input = 0;
  let cached = 0;
  let output = 0;
  let measured = 0;
  let calls: number | undefined = 0;
  let failed: number | undefined = 0;
  let spend: number | undefined = 0;
  for (const row of rows) {
    calls = calls !== undefined && count(row.calls) ? calls + row.calls : undefined;
    failed = failed !== undefined && count(row.calls_failed) ? failed + row.calls_failed : undefined;
    const cost = num(row.spend_usd);
    spend = spend !== undefined && cost !== undefined ? spend + cost : undefined;
    const { input_tokens: total, cached_tokens: read, output_tokens: out } = row;
    if (!count(total) || !count(read) || !count(out) || read > total) continue;
    input += total - read;
    cached += read;
    output += out;
    measured++;
  }
  return {
    app,
    calls,
    failed,
    spend,
    input,
    cached,
    output,
    tokens: input + output,
    measured,
    missing: measured < rows.length,
  };
}

export function callers(
  details: Json[],
  completeDays: string[],
  modelName: (key: string) => string,
  dollars: (value: number | undefined) => string,
): string {
  const days = new Set(completeDays.slice(-7));
  const recent = details.filter((row) => days.has(text(row.day)));
  const models = [...Map.groupBy(recent, (row) => text(row.model))].map(([model, rows]) => {
    const apps = Map.groupBy(rows, (row) => text(row.app).trim() || 'unknown');
    const groups = [...apps].map(([app, rows]) => usage(app, rows)).sort((a, b) => b.tokens - a.tokens);
    return { model, groups, total: groups.reduce((sum, group) => sum + group.tokens, 0) };
  });
  let missing = false;
  const rows = models
    .sort((a, b) => b.total - a.total)
    .flatMap(({ model, groups, total }) =>
      groups.map((group) => {
        const { app, calls, failed, measured, tokens } = group;
        missing ||= group.missing;
        const millions = (value: number) =>
          measured ? `${(value / 1_000_000).toFixed(1)}M${group.missing ? '+' : ''}` : '–';
        return {
          cells: [
            app === 'unknown' ? 'no caller recorded' : app,
            modelName(model),
            String(calls ?? '–'),
            failed === undefined ? '–' : calls ? `${failed} (${Math.round((100 * failed) / calls)}%)` : String(failed),
            millions(group.input),
            millions(group.cached),
            millions(group.output),
            measured && total ? `${Math.round((100 * tokens) / total)}%` : '–',
            dollars(group.spend),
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
      'No caller usage available.',
    ),
    missing ? '<p class="note">+ some calls have no token count</p>' : '',
  ].join('');
}
