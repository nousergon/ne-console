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
      { table: 'issue', item: 'a#1', stage: 'landed', taken: '2027-01-08T08:00:00Z', ended: '2027-01-08T10:00:00Z' },
      { table: 'issue', item: 'a#1', stage: 'landed', taken: '2027-01-07T08:00:00Z', ended: '2027-01-07T09:00:00Z' },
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
  assert.match(html, /Praxis: 2027-01-09 1/);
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

test("a landing in Praxis's running day counts even before its first finished day", () => {
  const running = { ...praxis, rows: [{ table: 'day', day: '2027-01-09', landed: 1 }] };
  const shipru = { generated_utc: recent, rows: [] };
  const html = page({ plan, praxis: running, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '1');
  assert.match(tile(html).note, /^\+1 on the 7 days before; Praxis 1, Shipru 0; Praxis counted up to 2027-01-10/);
  assert.match(html, /Praxis: 2027-01-10 1/);
});

test('a running day cannot make old Praxis figures current', () => {
  const rows = [
    { table: 'day', day: '2027-01-07', landed: 2 },
    { table: 'day', day: '2027-01-09', landed: 1 },
  ];
  const shipru = { generated_utc: recent, rows: [] };
  const html = page({ plan, praxis: { ...praxis, rows }, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '–');
  assert.match(tile(html).note, /Praxis is not known/);
  assert.doesNotMatch(html, /Praxis: 2027-01-10 1/);
});

test('a running Praxis day without a count leaves the cutoff at the last finished day', () => {
  const rows = [...praxis.rows, { table: 'day', day: '2027-01-09' }];
  const shipru = { generated_utc: recent, rows: [] };
  const shown = tile(page({ plan, praxis: { ...praxis, rows }, shipru, lines: [] }, now));
  assert.equal(shown.value, '1');
  assert.match(shown.note, /Praxis counted up to 2027-01-09/);
});

test('a finished Praxis day without a count leaves the combined total unknown', () => {
  const incomplete = { ...praxis, rows: [{ table: 'day', day: '2027-01-08' }] };
  const shipru = { generated_utc: recent, rows: [{ table: 'issue', stage: 'landed', ended: recent }] };
  const html = page({ plan, praxis: incomplete, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '–');
  assert.match(tile(html).note, /Praxis is not known/);
  assert.doesNotMatch(html, /Praxis: 2027-01-08 0/);
});

test('landings without item or taken stay distinct and appear on their UTC end dates', () => {
  const shipru = {
    generated_utc: recent,
    rows: [
      { table: 'issue', stage: 'landed', ended: '2027-01-10T01:00:00+02:00' },
      { table: 'issue', stage: 'landed', ended: recent },
    ],
  };
  const html = page({ plan, praxis, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '3');
  assert.match(html, /Shipru: 2027-01-09 1, 2027-01-10 1/);
});

test('future endings cannot raise the total or extend the chart', () => {
  const shipru = {
    generated_utc: recent,
    rows: ['2027-01-10T19:00:00Z', '2027-01-11T00:00:00Z'].map((ended, index) => ({
      table: 'issue',
      item: String(index),
      stage: 'landed',
      taken: recent,
      ended,
    })),
  };
  const html = page({ plan, praxis, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '1');
  assert.doesNotMatch(html, /2027-01-11/);
});

test('a Praxis record one or two days behind counts its last finished days in the shared week and says up to when', () => {
  const rows = Array.from({ length: 14 }, (_, index) => ({
    table: 'day',
    day: new Date(Date.UTC(2026, 11, 26 + index)).toISOString().slice(0, 10),
    landed: 10,
  }));
  const shipru = { generated_utc: recent, cadence_minutes: 30, rows: [] };
  const shown = tile(page({ plan, praxis: { ...praxis, rows }, shipru, lines: [] }, now));
  assert.equal(shown.value, '60');
  assert.match(shown.note, /^-10 on the 7 days before; Praxis 60, Shipru 0; Praxis counted up to 2027-01-09/);
});

test('a noon UTC landing from each builder falls in the same week and on the same chart day', () => {
  const shipru = {
    generated_utc: recent,
    cadence_minutes: 30,
    rows: [
      {
        table: 'issue',
        item: 'a#1',
        stage: 'landed',
        taken: '2027-01-09T11:00:00Z',
        ended: '2027-01-09T12:00:00Z',
      },
    ],
  };
  const html = page({ plan, praxis, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '2');
  assert.match(tile(html).note, /Praxis 1, Shipru 1/);
  assert.match(html, /Praxis: 2027-01-09 1/);
  assert.match(html, /Shipru: 2027-01-09 1/);
});

test('the Shipru chart runs through today on quiet days, with no zero days before its first try', () => {
  const shipru = {
    generated_utc: recent,
    rows: [
      {
        table: 'issue',
        item: 'a#1',
        stage: 'landed',
        taken: '2027-01-01T08:00:00Z',
        ended: '2027-01-02T10:00:00Z',
      },
    ],
  };
  const html = page({ plan, praxis, shipru, lines: [] }, now);
  assert.match(html, /<div class="legend">.*Shipru 0<\/span>/);
  assert.match(html, />2027-01-10<\/text>/);
  assert.doesNotMatch(html, />2026-12-31<\/text>/);
});

test('gaps in Praxis days do not stretch its seven-day window', () => {
  const sparse = {
    ...praxis,
    rows: [
      { table: 'day', day: '2026-12-27', landed: 20 },
      { table: 'day', day: '2027-01-01', landed: 5 },
      ...praxis.rows,
    ],
  };
  const shipru = {
    generated_utc: recent,
    rows: [
      { table: 'issue', stage: 'landed', ended: '2027-01-03T23:59:59Z' },
      { table: 'issue', stage: 'landed', ended: '2027-01-04T00:00:00Z' },
    ],
  };
  const shown = tile(page({ plan, praxis: sparse, shipru, lines: [] }, now));
  assert.equal(shown.value, '2');
  assert.match(shown.note, /-24 on the 7 days before/);
});
