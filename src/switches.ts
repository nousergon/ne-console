import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { table } from './blocks.ts';
import { html } from './page.ts';
import { type Json, object, text } from './record.ts';

export const SWITCHES_PATH = '/own/shipru/switches';
type Settings = { write: string[]; review: string[]; parallel: number };

const names = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((name) => text(name).trim());

function settings(value: unknown): Settings | undefined {
  const { write, review, parallel } = object(value);
  if (
    !names(write) ||
    !names(review) ||
    typeof parallel !== 'number' ||
    !Number.isSafeInteger(parallel) ||
    parallel < 1
  )
    return undefined;
  return { write, review, parallel };
}

/** The one row that says what is in force and what is allowed, or undefined when any of it cannot be trusted. */
function read(rows: Json[]) {
  const found = rows.filter((row) => row.table === 'switches');
  if (found.length !== 1 || !found[0]) return undefined;
  const row = found[0];
  const now = settings(row.now);
  const defaults = settings(row.settings);
  const allowed = settings(row.allowed);
  const { chosen, wrong } = row;
  if (
    !now ||
    !defaults ||
    !allowed ||
    typeof chosen !== 'boolean' ||
    (wrong !== null && (typeof wrong !== 'string' || !wrong.trim()))
  )
    return undefined;
  return { now, defaults, allowed, chosen, wrong };
}

const PACIFIC = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Los_Angeles',
  dateStyle: 'short',
  timeStyle: 'short',
});
/** A Pacific wall time, such as 2027-01-31T00:00, as an instant. An hour that comes twice means its first time. */
function instantOf(wall: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall)) return undefined;
  return ['-07:00', '-08:00']
    .map((offset) => Date.parse(`${wall}:00${offset}`))
    .find((at) => !Number.isNaN(at) && PACIFIC.format(at) === wall.replace('T', ' '));
}

/** What a sent form chooses, or why it is refused. The defaults are an empty choice. */
export function choose(
  rows: Json[],
  fields: URLSearchParams,
  now: Date,
): { reason: string } | { choice: Partial<Settings> & { until?: string } } {
  const allowed = read(rows)?.allowed;
  if (!allowed) return { reason: 'settings_row' };
  if (fields.has('defaults')) return { choice: {} };
  if (fields.getAll('parallel').length > 1 || fields.getAll('until').length > 1) return { reason: 'bad_form' };
  const write = fields.getAll('write').filter(Boolean);
  const review = fields.getAll('review').filter(Boolean);
  if (!write.length) return { reason: 'no_writer' };
  if (!review.length) return { reason: 'no_reviewer' };
  if (!write.every((name) => allowed.write.includes(name)) || !review.every((name) => allowed.review.includes(name)))
    return { reason: 'unknown_name' };
  if (new Set(write).size < write.length || new Set(review).size < review.length) return { reason: 'repeated_name' };
  const count = fields.get('parallel') ?? '';
  const parallel = Number(count);
  if (!/^[1-9]\d*$/.test(count) || parallel > allowed.parallel) return { reason: 'bad_parallel' };
  const wall = fields.get('until');
  if (!wall) return { choice: { write, review, parallel } };
  const until = instantOf(wall);
  if (until === undefined) return { reason: 'bad_until' };
  if (until <= now.getTime()) return { reason: 'past_until' };
  return { choice: { write, review, parallel, until: new Date(until).toISOString().replace('.000Z', 'Z') } };
}

/**
 * Shipru may read the file at any moment, so it is written in full under another name, then renamed.
 * It holds an email, so only its owner and its group can read it: Shipru may run as another user in that group.
 */
export async function save(folder: string, choice: Json): Promise<void> {
  const draft = join(folder, `.shipru.json.${randomUUID()}`);
  try {
    await writeFile(draft, JSON.stringify(choice), { flag: 'wx', flush: true, mode: 0o640 });
    await rename(draft, join(folder, 'shipru.json'));
  } catch (error) {
    await rm(draft, { force: true }).catch(() => undefined);
    throw error;
  }
}

function form(action: string, now: Settings, allowed: Settings): string {
  const places = (field: 'write' | 'review', role: string) =>
    allowed[field]
      .map((_, place) => {
        const options = allowed[field].map(
          (name) =>
            `<option value="${html(name)}"${name === now[field][place] ? ' selected' : ''}>${html(name)}</option>`,
        );
        const label = `${['1st', '2nd', '3rd'][place] ?? `${place + 1}th`} ${role}`;
        return `<label>${label} <select name="${field}"><option value="">nobody</option>${options.join('')}</select></label> `;
      })
      .join('');
  return (
    `<form method="post" action="${html(action)}"><p>${places('write', 'writer')}</p><p>${places('review', 'reviewer')}</p>` +
    `<p><label>Issues at once <input type="number" name="parallel" min="1" max="${allowed.parallel}" value="${now.parallel}" required></label> ` +
    '<label>Until, Pacific time (optional) <input type="datetime-local" name="until"></label></p>' +
    '<p><button>Use these settings</button> <button name="defaults" value="1" formnovalidate>Back to the defaults</button></p>' +
    '<p class="note">Shipru follows within a minute; until then this page shows the earlier settings.</p></form>'
  );
}

/** `action` is where the form is sent; without it there is no form. */
export function switches(rows: Json[], action?: string): string {
  const heading = '<h2>Settings in force</h2>';
  const row = read(rows);
  if (!row) return `${heading}<p>not known</p>`;
  const { now, defaults, allowed, chosen, wrong } = row;
  const cells = (label: string, { write, review, parallel }: Settings) => ({
    cells: [label, write.join(' → '), review.join(' → '), String(parallel)],
  });
  const values = [cells('Now', now)];
  if (chosen) values.push(cells('Defaults', defaults));
  return (
    heading +
    (chosen ? '<p>A person changed the defaults.</p>' : '') +
    (wrong ? `<p>Shipru does not follow the chosen settings. ${html(wrong)}</p>` : '') +
    table(['Settings', 'Writers in order', 'Reviewers in order', 'Issues at once'], values, 'not known') +
    (action ? form(action, now, allowed) : '')
  );
}
