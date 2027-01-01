import { table } from './blocks.ts';
import { html } from './page.ts';
import { type Json, object, text } from './record.ts';

const names = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((name) => text(name).trim());

function settings(value: unknown) {
  const { write, review, parallel } = object(value);
  if (
    !names(write) ||
    !names(review) ||
    typeof parallel !== 'number' ||
    !Number.isSafeInteger(parallel) ||
    parallel < 1
  )
    return undefined;
  return [write.join(' → '), review.join(' → '), String(parallel)];
}

export function switches(rows: Json[]): string {
  const heading = '<h2>Settings in force</h2>';
  const unknown = `${heading}<p>not known</p>`;
  const found = rows.filter((row) => row.table === 'switches');
  if (found.length !== 1 || !found[0]) return unknown;
  const row = found[0];
  const now = settings(row.now);
  const defaults = settings(row.settings);
  const { chosen, wrong } = row;
  if (
    !now ||
    !defaults ||
    !settings(row.allowed) ||
    typeof chosen !== 'boolean' ||
    (wrong !== null && (typeof wrong !== 'string' || !wrong.trim()))
  )
    return unknown;

  const values = [{ cells: ['Now', ...now] }];
  if (chosen) values.push({ cells: ['Defaults', ...defaults] });
  return (
    heading +
    (chosen ? '<p>A person changed the defaults.</p>' : '') +
    (wrong ? `<p>Shipru does not follow the chosen settings. ${html(wrong)}</p>` : '') +
    table(['Settings', 'Writers in order', 'Reviewers in order', 'Issues at once'], values, 'not known')
  );
}
