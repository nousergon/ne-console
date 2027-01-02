import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/delivery.ts';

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

test('an impossible ending adds no landing to the total or the day it would roll into', () => {
  const march = new Date('2027-03-02T12:00:00Z');
  const shipru = {
    generated_utc: march.toISOString(),
    rows: [{ table: 'issue', stage: 'landed', taken: '2027-03-01T08:00:00Z', ended: '2027-02-30T10:00:00Z' }],
  };
  const html = page({ plan, shipru, lines: [] }, march);
  assert.equal(tile(html).value, '0');
  assert.match(html, /Shipru: 2027-03-01 0, 2027-03-02 0/);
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
      { table: 'issue', stage: 'landed', ended: '2026-12-20T00:00:00Z' },
      { table: 'issue', stage: 'landed', ended: '2027-01-03T23:59:59Z' },
      { table: 'issue', stage: 'landed', ended: '2027-01-04T00:00:00Z' },
    ],
  };
  const shown = tile(page({ plan, shipru, lines: [] }, now));
  assert.equal(shown.value, '1');
  assert.match(shown.note, /^0 on the 7 days before/);
});

const landings = (from: number, count: number, day: number) =>
  Array.from({ length: count }, (_, index) => ({
    table: 'issue',
    item: `a#${from + index}`,
    stage: 'landed',
    taken: new Date(now.getTime() - day * 86_400_000 - 120_000).toISOString(),
    ended: new Date(now.getTime() - day * 86_400_000 - 60_000).toISOString(),
  }));

test('a record that does not reach back a whole week before gives no change, never a small one', () => {
  const shipru = { generated_utc: recent, rows: [...landings(0, 2, 9), ...landings(10, 5, 1)] };
  assert.equal(tile(page({ plan, shipru, lines: [] }, now)).note, 'the week before is not covered by the record');
});

test('an earlier try of an item that landed again today still shows how far the record reaches', () => {
  const again = { ...landings(0, 1, 20)[0], stage: 'failed' };
  const shipru = {
    generated_utc: recent,
    rows: [again, ...landings(0, 1, 0), ...landings(1, 300, 9), ...landings(400, 561, 2)],
  };
  const shown = tile(page({ plan, shipru, lines: [] }, now));
  assert.equal(shown.value, '562');
  assert.equal(shown.note, '+262 on the 7 days before');
});

test('a current Shipru record with no rows reads as not known, never 0 landed', () => {
  const shown = tile(page({ plan, shipru: { generated_utc: recent, rows: [] }, lines: [] }, now));
  assert.equal(shown.value, '–');
  assert.match(shown.note, /no issue rows/);
});

const code = (html: string) =>
  /<div class="tile" style="background:([^"]+)"><b>([^<]*)<\/b><span>Lines of code<\/span><small>([^<]*)<\/small>/.exec(
    html,
  );

test('code that grew is amber to watch and left out of the not-known list', () => {
  const lines = [
    { day: '2027-01-01', repo: 'a', code: 100000 },
    { day: '2027-01-10', repo: 'a', code: 220354 },
  ];
  const html = page({ plan, lines }, now);
  assert.deepEqual(code(html)?.slice(1), ['#fdecb8', '220,354', 'grew +120,354 since 2027-01-01; fewer is better']);
  assert.doesNotMatch(/Not known:[^<]*/.exec(html)?.[0] ?? '', /lines of code/);
});

test('a repository skipped today counts at its last size in both the total and the change', () => {
  const lines = [
    { day: '2027-01-08', repo: 'a', code: 100 },
    { day: '2027-01-08', repo: 'b', code: 100 },
    { day: '2027-01-09', repo: 'a', code: 50 },
    { day: '2027-01-09', repo: 'b', code: 100 },
    { day: '2027-01-10', repo: 'b', code: 110 },
  ];
  assert.deepEqual(code(page({ plan, lines }, now))?.slice(2), ['160', '-40 since 2027-01-08; fewer is better']);
});

const repos = (html: string) =>
  [...html.slice(html.indexOf('<h2>Largest repositories')).matchAll(/<tr[^>]*>(<td.*?)<\/tr>/g)].map(([, row]) =>
    [...(row ?? '').matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(([, cell]) => cell),
  );

test('a repository without a line count counts as 0 lines, so the code seems to shrink or grow by all of it', () => {
  const [one, two] = ['2027-01-09', '2027-01-10'];
  for (const bad of [undefined, null, '5000', -1, 0.5, Number.NaN]) {
    const shrunk = page(
      {
        plan,
        lines: [
          { day: one, repo: 'a', code: 5000, config: 10, docs: 20 },
          { day: one, repo: 'b', code: 4000, config: 10, docs: 20 },
          { day: two, repo: 'a', code: bad, config: bad, docs: bad },
          { day: two, repo: 'b', code: 4000, config: 0, docs: 20 },
        ],
      },
      now,
    );
    assert.deepEqual(code(shrunk)?.slice(2), ['9,000', '0 since 2027-01-09; fewer is better']);
    assert.match(
      shrunk,
      /No line count on 2027-01-10 for 1 of 2 repositories; 1 of them count at their last known size/,
    );
    assert.deepEqual(repos(shrunk), [
      ['a', '5,000', '0', one, '–', '–'],
      ['b', '4,000', '0', one, '0', '20'],
    ]);
    const grown = page(
      {
        plan,
        lines: [
          { day: one, repo: 'a', code: bad },
          { day: one, repo: 'b', code: 4000 },
          { day: two, repo: 'a', code: 5000 },
          { day: two, repo: 'b', code: 4000 },
        ],
      },
      now,
    );
    assert.deepEqual(code(grown)?.slice(2), ['9,000', '0 since 2027-01-09; fewer is better']);
    assert.doesNotMatch(grown, /No line count/);
  }
});

test('a repository that never had a line count is listed with 0 lines, or a counted 0 as not known', () => {
  const lines = Array.from({ length: 4 }, (_, i) => ({ day: '2027-01-10', repo: `r${i}`, code: i }));
  const html = page({ plan, lines: [{ day: '2027-01-10', repo: 'never' }, ...lines] }, now);
  assert.deepEqual(
    repos(html).map((row) => row.slice(0, 4)),
    [...lines.toReversed().map(({ repo, code, day }) => [repo, String(code), '0', day]), ['never', '–', '–', '–']],
  );
  assert.match(html, /for 1 of 5 repositories; 0 of them/);
  // With no count at all there is no size and no change.
  const none = ['2027-01-09', '2027-01-10'].map((day) => ({ day, repo: 'never' }));
  const unknown = page({ plan, lines: none }, now);
  assert.deepEqual(code(unknown)?.slice(2), ['–', 'change not known']);
  assert.match(unknown, /code size unknown\./);
});

test('the first of two rows of one repository and day counts, so its size or its change is that of no day', () => {
  const [one, two] = ['2027-01-09', '2027-01-10'];
  const shown = (...sizes: [string, unknown][]) =>
    page({ plan, lines: sizes.map(([day, code]) => ({ day, repo: 'a', code })) }, now);
  const twiceLast = shown([one, 100], [two, 150], [two, null]);
  assert.deepEqual(code(twiceLast)?.slice(2), ['100', '0 since 2027-01-09; fewer is better']);
  assert.match(twiceLast, /No line count on 2027-01-10 for 1 of 1 repositories; 1 of them/);
  const twiceFirst = shown([one, 150], [one, 100], [two, 100]);
  assert.deepEqual(code(twiceFirst)?.slice(2), ['100', '0 since 2027-01-09; fewer is better']);
  assert.deepEqual(repos(twiceFirst), [['a', '100', '0', one, '–', '–']]);
});
