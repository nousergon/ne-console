/** Router's caller shares count new input and output. Cache reads are shown separately. */
import { heading, table } from './blocks.ts';
import { type Json, text } from './record.ts';

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function usage(rows: Json[]) {
  let input = 0;
  let cached = 0;
  let output = 0;
  let measured = 0;
  for (const row of rows) {
    const { input_tokens: total, cached_tokens: read, output_tokens: out } = row;
    if (!count(total) || !count(read) || !count(out) || read > total) continue;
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

export function callers(
  details: Json[],
  completeDays: string[],
  modelName: (key: string) => string,
  summary: (rows: Json[]) => { calls: number; failed: number | undefined; price: string },
): string {
  const days = new Set(completeDays.slice(-7));
  const recent = details.filter((row) => days.has(text(row.day)));
  const models = [...Map.groupBy(recent, (row) => text(row.model))].map(([model, rows]) => {
    const apps = Map.groupBy(rows, (row) => text(row.app).trim() || 'unknown');
    const groups = [...apps]
      .map(([app, rows]) => ({
        app,
        ...usage(rows),
        counts: rows.every((row) => count(row.calls)) ? summary(rows) : undefined,
      }))
      .sort((a, b) => b.tokens - a.tokens);
    return { model, groups, total: groups.reduce((sum, group) => sum + group.tokens, 0) };
  });
  let missing = false;
  const rows = models
    .sort((a, b) => b.total - a.total)
    .flatMap(({ model, groups, total }) =>
      groups.map((group) => {
        const { app, counts, measured, tokens } = group;
        const calls = counts?.calls;
        const failed = counts?.failed;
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
            counts?.price ?? '–',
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
