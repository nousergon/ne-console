import { pct, table } from './blocks.ts';
import { html } from './page.ts';
import { FEW } from './pairs.ts';
import { instant, type Json, num, text } from './record.ts';
import { quantile } from './work.ts';

const DAYS = 7;
const STEPS = ['Waiting', 'Writing', 'Checking', 'Reviewing', 'Merging'];
const duration = (minutes: number): string =>
  minutes < 120 ? `${Math.round(minutes)} min` : `${(minutes / 60).toFixed(1)} h`;
const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

export function steps(rows: Json[], now: Date): string {
  const heading = `<h2>Where an issue's time goes, last ${DAYS} days</h2>`;
  const end = now.getTime();
  const start = end - DAYS * 86_400_000;
  const columns = STEPS.map((step) => ({ step, values: [] as number[] }));
  let count = 0;
  const omitted: string[] = [];
  for (const row of rows) {
    if (row.table !== 'issue' || row.stage !== 'landed') continue;
    const ended = instant(row.ended);
    if (ended !== undefined && (ended < start || ended > end)) continue;
    const times = STEPS.map((step) => num(row[`${step.toLowerCase()}_minutes`])).filter(
      (value): value is number => value !== undefined && value >= 0,
    );
    if (ended === undefined || times.length !== STEPS.length) {
      omitted.push(text(row.item).split(':')[0] || 'unnamed');
      continue;
    }
    for (const [index, value] of times.entries()) columns[index]?.values.push(value);
    count++;
  }
  const note = omitted.length
    ? `<p class="note">Left out ${omitted.length} with missing or invalid times: ${html(omitted.join(', '))}.</p>`
    : '';
  if (!count) return heading + (note || `<p>No issue landed in the last ${DAYS} days.</p>`);

  const total = sum(columns.map(({ values }) => sum(values)));
  const body = columns.map(({ step, values }) => ({
    cells: [step, duration(quantile(values, 0.5)), duration(quantile(values, 0.9)), pct((sum(values) / total) * 100)],
  }));
  return (
    heading +
    `<p class="note">${count} ${count === 1 ? 'issue' : 'issues'}.${count < FEW ? ' Too few to judge.' : ''}</p>` +
    note +
    table(['Step', 'Middle issue', 'Slowest tenth takes over', 'Share of all time'], body, '')
  );
}
