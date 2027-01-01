import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/delivery.ts';
import { text } from '../src/text.ts';

const now = new Date('2027-01-10T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const plan = { generated_utc: recent, cadence_minutes: 60, rows: [] };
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
  const html = page({ plan, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '3');
  assert.match(html, /Shipru: 2027-01-07 0, 2027-01-08 1, 2027-01-09 2/);
  assert.doesNotMatch(html, /2027-01-06/);
});

test('a stale Shipru record makes the tile say Shipru is not known, never a total', () => {
  const shipru = {
    generated_utc: new Date(now.getTime() - 5 * 3_600_000).toISOString(),
    cadence_minutes: 30,
    rows: [
      { table: 'issue', item: 'a#1', stage: 'landed', taken: '2027-01-09T08:00:00Z', ended: '2027-01-09T10:00:00Z' },
    ],
  };
  const shown = tile(page({ plan, shipru, lines: [] }, now));
  assert.equal(shown.value, '–');
  assert.match(shown.note, /Shipru is not known/);
});

test('a current Shipru record without issues is not known, never nothing landed', () => {
  const html = page({ plan, shipru: { generated_utc: recent, rows: [] }, lines: [] }, now);
  assert.equal(tile(html).value, '–');
  assert.match(tile(html).note, /Shipru is not known/);
  assert.match(html, /Not known: items landed in 7 days/);
});

test('landings without item or taken stay distinct and appear on their UTC end dates', () => {
  const shipru = {
    generated_utc: recent,
    rows: [
      { table: 'issue', stage: 'landed', ended: '2027-01-10T01:00:00+02:00' },
      { table: 'issue', stage: 'landed', ended: recent },
    ],
  };
  const html = page({ plan, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '2');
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
  const html = page({ plan, shipru, lines: [] }, now);
  assert.equal(tile(html).value, '0');
  assert.doesNotMatch(html, /2027-01-11/);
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
  const html = page({ plan, shipru, lines: [] }, now);
  assert.match(html, /<div class="legend">.*Shipru 0<\/span>/);
  assert.match(html, />2027-01-10<\/text>/);
  assert.doesNotMatch(html, />2026-12-31<\/text>/);
});

test('the seven-day window starts at UTC midnight six days back', () => {
  const shipru = {
    generated_utc: recent,
    rows: [
      { table: 'issue', stage: 'landed', ended: '2026-12-28T00:00:00Z' },
      { table: 'issue', stage: 'landed', ended: '2027-01-03T23:59:59Z' },
      { table: 'issue', stage: 'landed', ended: '2027-01-04T00:00:00Z' },
    ],
  };
  const shown = tile(page({ plan, shipru, lines: [] }, now));
  assert.equal(shown.value, '1');
  assert.match(shown.note, /^-1 on the 7 days before/);
});

const landings = (count: number, daysAgo: number) =>
  Array.from({ length: count }, () => ({
    table: 'issue',
    stage: 'landed',
    ended: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
  }));

test('a week before that the record only partly holds is never compared with', () => {
  const note = (rows: object[]) => tile(page({ plan, shipru: { generated_utc: recent, rows }, lines: [] }, now)).note;
  const older = { table: 'issue', stage: 'stopped', taken: '2026-12-01T00:00:00Z', ended: '2026-12-02T00:00:00Z' };
  assert.equal(note([older, ...landings(2, 9), ...landings(562, 1)]), 'the week before is not covered by the record');
  assert.equal(note([...landings(1, 20), ...landings(300, 9), ...landings(562, 1)]), '+262 on the 7 days before');
  // An item that landed 20 days ago and again today still shows that the record reaches back.
  const twice = [...landings(1, 20), ...landings(1, 0)].map((row) => ({ ...row, item: 'a#1', taken: row.ended }));
  assert.equal(note([...twice, ...landings(3, 9)]), '-2 on the 7 days before');
});

test('code that grew is amber and said to have grown, and only a late count is named as not known', () => {
  const html = (last: string) =>
    page(
      {
        plan,
        shipru: { generated_utc: recent, rows: landings(1, 1) },
        lines: [
          { day: '2027-01-01', repo: 'a', code: 1_000 },
          { day: last, repo: 'a', code: 121_354 },
        ],
      },
      now,
    );
  const grown = html('2027-01-10');
  const read = text(grown);
  assert.match(read, /^\[AMBER\] .*\+120,354 since 2027-01-01\.$/m);
  assert.match(read, /- Lines of code: 121,354 \(grew 120,354 since 2027-01-01; fewer is better\) \[AMBER\]/);
  assert.doesNotMatch(read, /not known/i);
  assert.match(html('2027-01-05'), /Not known: lines of code\./);
});

test('a repository that shrank and was then skipped is not left out of the change, as if code had grown', () => {
  const lines = [
    { day: '2027-01-08', repo: 'a', code: 100 },
    { day: '2027-01-08', repo: 'b', code: 100 },
    { day: '2027-01-09', repo: 'a', code: 50 },
    { day: '2027-01-10', repo: 'a', code: null },
    { day: '2027-01-10', repo: 'b', code: 110 },
  ];
  const read = text(page({ plan, shipru: { generated_utc: recent, rows: landings(1, 1) }, lines }, now));
  assert.match(read, /- Lines of code: 160 \(-40 since 2027-01-08; fewer is better\)/);
});
