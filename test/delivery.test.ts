import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/delivery.ts';

const now = new Date('2027-01-10T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const plan = { generated_utc: recent, cadence_minutes: 60, rows: [] };
const praxis = {
  generated_utc: recent,
  cadence_minutes: 30,
  rows: [{ table: 'day', day: '2027-01-08', landed: 1, last20_first_attempt_pct: 60 }],
};
const tile = (html: string) => {
  const found =
    /<div class="tile"[^>]*><b>([^<]*)<\/b><span>Items landed in 7 days<\/span><small>([^<]*)<\/small><\/div>/.exec(
      html,
    );
  return { value: found?.[1] ?? '', note: found?.[2] ?? '' };
};

test("Shipru's latest try counts once on its UTC landed day, and already_done never counts", () => {
  const shipru = {
    generated_utc: recent,
    cadence_minutes: 30,
    rows: [
      { table: 'issue', item: 'a#1', stage: 'stopped', taken: '2027-01-07T08:00:00Z', ended: '2027-01-07T09:00:00Z' },
      { table: 'issue', item: 'a#1', stage: 'landed', taken: '2027-01-08T08:00:00Z', ended: '2027-01-08T10:00:00Z' },
      {
        table: 'issue',
        item: 'a#2',
        stage: 'already_done',
        taken: '2027-01-08T08:00:00Z',
        ended: '2027-01-08T09:00:00Z',
      },
      { table: 'issue', item: 'a#3', stage: 'landed', taken: '2027-01-09T08:00:00Z', ended: '2027-01-09T10:00:00Z' },
      { table: 'issue', item: 'a#4', stage: 'landed', taken: '2027-01-09T08:00:00Z', ended: '2027-01-09T11:00:00Z' },
    ],
  };
  const html = page({ plan, praxis, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '4');
  assert.match(html, /Praxis: 2027-01-08 1/);
  assert.match(html, /Shipru: 2027-01-07 0, 2027-01-08 1, 2027-01-09 2/);
  assert.doesNotMatch(html, /2027-01-06/);
  assert.match(html, /by Praxis and Shipru/);
});

test('a stale Shipru record makes the tile say Shipru is not known, never Praxis as the total', () => {
  const shipru = {
    generated_utc: new Date(now.getTime() - 5 * 3_600_000).toISOString(),
    cadence_minutes: 30,
    rows: [
      { table: 'issue', item: 'a#1', stage: 'landed', taken: '2027-01-09T08:00:00Z', ended: '2027-01-09T10:00:00Z' },
    ],
  };
  const shown = tile(page({ plan, praxis, shipru, lines: [] }, now));
  assert.equal(shown.value, '–');
  assert.match(shown.note, /Shipru is not known/);
});
