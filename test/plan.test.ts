import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Read, page as renderPlan } from '../src/plan.ts';
import { type Json, list } from '../src/record.ts';
import { text } from '../src/text.ts';

function page(found: Read, now: Date) {
  const rows = [...Map.groupBy(list(found.week?.rows), (row) => row.milestone)].map(([week, entries]) => ({
    week,
    title: week,
    url: '',
    starts: entries[0]?.starts,
    due: entries[0]?.due,
    closed_at: now.toISOString(),
    retro: null,
    note: null,
    counts: {
      planned: 0,
      added: 0,
      finished: 0,
      not_planned: 0,
      moved: 0,
      left: 0,
      open: 0,
      ad_hoc: 0,
      ad_hoc_finished: 0,
    },
    items: [],
    tracks: [],
    ad_hoc: [],
  }));
  return renderPlan({ sprints: { generated_utc: now.toISOString(), rows }, ...found }, now);
}

const GOOD = '#d7f5dd';
const now = new Date('2026-12-28T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const ledger = { status: 'ok', ran_at: at, valid_until: new Date(now.getTime() + 3_600_000).toISOString() };
const track = (id: string, due: string) => ({ table: 'track', track: id, title: id, state: 'open', due });
const item = (id: string, of: string, state: string, order: number) => ({
  table: 'item',
  track: of,
  item: id,
  title: id,
  state,
  order,
  moved_at: at,
});
const tone = (html: string) => /<p class="verdict" style="background:([^"]+)"/.exec(html)?.[1];

test('a track with no item in progress, or past its due date, is named and never green', () => {
  const html = page(
    {
      ledger,
      plan: {
        generated_utc: at,
        rows: [
          track('plans#1', '2027-01-03'),
          item('praxis#5', 'plans#1', 'in progress', 1),
          track('plans#2', '2027-01-03'),
          item('gen#7', 'plans#2', 'not started', 1),
          track('plans#3', '2026-12-27'),
          item('lib#9', 'plans#3', 'in progress', 1),
        ],
      },
    },
    now,
  );
  assert.notEqual(tone(html), GOOD);
  assert.match(html, /2 moving, 1 stalled, 1 past due/);
  assert.match(html, /no item in progress/);
  assert.match(html, /past due 2026-12-27/);
  assert.match(html, /gen#7/);
});

test('the tracks Now cell marks reviews without changing counts, colours, or other cells', () => {
  const working = { ...item('a#1', 'plans#1', 'in progress', 1), title: '<Fix it>' };
  const show = (fields: Json) =>
    page(
      {
        ledger,
        plan: {
          generated_utc: at,
          rows: [track('plans#1', ''), { ...working, ...fields }, item('a#2', 'plans#1', 'in progress', 2)],
        },
      },
      now,
    );
  const before = show({});
  assert.match(before, /<td>&#60;Fix it&#62;; a#2<\/td>/);
  const review_since = '2026-12-28T17:31:00Z';
  assert.equal(
    show({ review_since, review_url: 'https://github.com/example/repo/pull/9' }),
    before.replace('<td>&#60;Fix it&#62;; a#2</td>', '<td>&#60;Fix it&#62; (in review); a#2</td>'),
  );
  assert.match(show({ review_since }), /<td>&#60;Fix it&#62; \(review status not known\); a#2<\/td>/);
  assert.equal(show({ review_since: null, review_url: null }), before);
});

test('an empty plan, or a ledger that does not balance, never reads as every track moving', () => {
  const empty = page({ ledger, plan: { generated_utc: at, rows: [] } }, now);
  assert.notEqual(tone(empty), GOOD);
  assert.match(empty, /No track is open/);
  const unbalanced = page(
    {
      ledger: { ...ledger, status: 'attention', summary: 'does not balance: praxis#5' },
      plan: { generated_utc: at, rows: [track('plans#1', ''), item('praxis#5', 'plans#1', 'in progress', 1)] },
    },
    now,
  );
  assert.notEqual(tone(unbalanced), GOOD);
  assert.match(unbalanced, /does not balance: praxis#5/);
});

test('a dropped item neither counts as planned nor as done', () => {
  const html = page(
    {
      ledger,
      plan: {
        generated_utc: at,
        rows: [
          track('plans#1', ''),
          item('a#1', 'plans#1', 'done', 1),
          item('a#2', 'plans#1', 'dropped', 2),
          item('a#3', 'plans#1', 'in progress', 3),
        ],
      },
      week: {
        generated_utc: at,
        rows: [
          {
            table: 'cycle',
            milestone: 'plan',
            starts: '2026-12-28T16:00:00Z',
            due: '2027-01-03',
            item: 'a#3',
            title: 'a#3',
            url: 'https://example.org/issues/3',
            track: 'plans#1',
            state: 'open',
            added: false,
          },
        ],
      },
    },
    now,
  );
  assert.match(html, /1 of 2 items done \(50%\)/);
  assert.equal(tone(html), GOOD);
});

test('an open track with no items, or with every item done, is not counted as moving', () => {
  const html = page(
    {
      ledger,
      plan: {
        generated_utc: at,
        rows: [track('plans#1', ''), track('plans#2', ''), item('a#1', 'plans#2', 'done', 1)],
      },
    },
    now,
  );
  assert.notEqual(tone(html), GOOD);
  assert.match(html, /0 moving, 1 with every item done but still open, 1 with no items/);
  assert.match(html, /0\/2/);
});

test('a target date is shown with the pace it needs, so an unreachable date never reads as on course', () => {
  // 10 items left, due 2027-01-03, read 2026-12-28: 7 days counted inclusively, so 2 a day; 1 done in the last 7 days.
  const rows = [
    track('plans#1', '2027-01-03'),
    item('a#1', 'plans#1', 'done', 1),
    ...Array.from({ length: 10 }, (_, n) => item(`b#${n}`, 'plans#1', 'in progress', n + 2)),
  ];
  const html = page({ ledger, plan: { generated_utc: at, rows } }, now);
  assert.match(html, /needs 2 a day, made 0 a day in the last 7/);
});

test('a pace slower than the target needs never shows as a plain figure', () => {
  const rows = [
    track('plans#1', '2026-12-31'),
    item('a#1', 'plans#1', 'in progress', 1),
    item('a#2', 'plans#1', 'not started', 2),
  ];
  const html = page({ ledger, plan: { generated_utc: at, rows } }, now);
  // Two items left in four days needs 1 a day; none was done in the last 7.
  assert.match(html, /needs 1 a day, made 0 a day in the last 7/);
  const tile = /<div class="tile" style="background:([^"]+)"[^>]*>(?:(?!<\/div>).)*Items done/s.exec(html)?.[1];
  assert.equal(tile, '#fdd8d8');
});

test('tracks follow the priority order, and an unranked track never jumps ahead of a ranked one by its due date', () => {
  const html = page(
    {
      ledger,
      plan: {
        generated_utc: at,
        rows: [
          { ...track('plans#1', '2027-01-01') },
          { ...track('plans#2', '2027-03-01'), rank: 2 },
          { ...track('plans#3', '2027-02-01'), rank: 1 },
        ],
      },
    },
    now,
  );
  const tracks = html.slice(html.indexOf('>Tracks<'));
  const place = (id: string) => tracks.indexOf(`>${id}<`);
  assert.ok(place('plans#3') < place('plans#2') && place('plans#2') < place('plans#1'));
});

const cycle = (n: number, fields: Json = {}): Json => ({
  table: 'cycle',
  milestone: '7-day plan 2026-12-28',
  starts: '2026-12-28T16:00:00Z',
  due: '2027-01-03',
  item: `a#${n}`,
  title: `a#${n}`,
  url: `https://github.com/example/a/issues/${n}`,
  track: 'plans#1',
  state: 'open',
  closed_at: null,
  added: false,
  ...fields,
});

test("the week's score counts an issue closed as not planned as expected and leaves an added one out", () => {
  const html = page(
    {
      ledger,
      plan: { generated_utc: at, rows: [track('plans#1', '2027-01-03'), item('a#1', 'plans#1', 'in progress', 1)] },
      week: {
        generated_utc: at,
        rows: [
          cycle(1, { state: 'finished', closed_at: at }),
          cycle(2, { state: 'not planned', closed_at: at }),
          cycle(3, { state: 'finished', closed_at: at, added: true, milestoned_at: '2026-12-28T17:00:00Z' }),
          cycle(4, { track: null }),
        ],
      },
    },
    now,
  );
  assert.match(html, /1 of 3 planned finished \(33%\); 1 of 1 added/);
  assert.match(html, /plans#1<\/td><td>2<\/td><td>1<\/td><td>50%<\/td><td>1<\/td><td>1<\/td>/);
  assert.match(html, /No track: its parent is not a track/);
  assert.doesNotMatch(html, /Previous plan/);
});

test('finished issues include added work and sort by close time within a Pacific day', () => {
  const html = page(
    {
      ledger,
      plan: { generated_utc: at, rows: [{ ...track('plans#1', ''), title: 'First & foremost' }] },
      week: {
        generated_utc: at,
        rows: [
          cycle(1, { state: 'finished', closed_at: '2026-12-28T17:30:00Z' }),
          cycle(2, { state: 'not planned', closed_at: at }),
          cycle(3, {
            state: 'finished',
            closed_at: at,
            added: true,
            milestoned_at: '2026-12-28T17:00:00Z',
            track: null,
          }),
          cycle(4),
        ],
      },
    },
    now,
  );
  const finished = /<h2>Finished this week<\/h2><table>(.*?)<\/table>/.exec(html)?.[1] ?? '';
  const rows = [...finished.matchAll(/<tr><td>(.*?)<\/tr>/g)];
  assert.equal(rows.length, 2);
  assert.match(rows[0]?.[1] ?? '', /issues\/3"[^>]*>a#3<\/a><\/td><td>No track<\/td><td>2026-12-28<\/td><td>yes<\/td>/);
  assert.match(rows[1]?.[1] ?? '', /a#1<\/a><\/td><td>First &#38; foremost<\/td><td>2026-12-28<\/td><td>no<\/td>/);
});

test("the added table matches the current plan's count and never presents an incomplete list as known", () => {
  const render = (...rows: Json[]) =>
    page(
      {
        ledger,
        plan: { generated_utc: at, rows: [{ ...track('plans#1', '2027-01-03'), title: 'First & foremost' }] },
        week: { generated_utc: at, rows },
      },
      now,
    );
  const expected = cycle(1);
  const older = cycle(2, { added: true, milestoned_at: '2026-12-28T17:05:00Z', track: null });
  const newer = cycle(3, {
    added: true,
    milestoned_at: '2026-12-28T09:10:00-08:00',
    title: '<Fast & done>',
    state: 'finished',
    closed_at: at,
  });
  const previous = cycle(4, {
    milestone: 'previous',
    starts: '2026-12-21T16:00:00Z',
    due: '2026-12-27',
    added: true,
    milestoned_at: '2026-12-22T17:00:00Z',
  });
  const next = cycle(5, { milestone: 'next', starts: '2027-01-04T17:00:00Z', due: '2027-01-10' });
  const html = render(expected, older, next, newer, previous);
  const added = /<\/table><h2>Added this week<\/h2><p class="note">([^<]*)<\/p><table>(.*?)<\/table>/.exec(html);
  assert.match(added?.[1] ?? '', /counted apart and not in the score/);
  assert.match(added?.[2] ?? '', /<th>Issue<\/th><th>Track<\/th><th>Added on<\/th><th>State<\/th>/);
  const rows = [...(added?.[2] ?? '').matchAll(/<tr><td>(.*?)<\/tr>/g)];
  assert.equal(rows.length, 2);
  assert.match(
    html,
    new RegExp(`Week&#39;s plan score</span><small>0 of 1 expected finished;[^<]*; ${rows.length} added</small>`),
  );
  assert.match(
    rows[0]?.[0] ?? '',
    /href="https:\/\/github.com\/example\/a\/issues\/3"[^>]*>&#60;Fast &#38; done&#62;<\/a><\/td><td>First &#38; foremost<\/td><td>Dec 28, 9:10 AM PT<\/td><td>finished<\/td>/,
  );
  assert.match(
    rows[1]?.[0] ?? '',
    /href="https:\/\/github.com\/example\/a\/issues\/2"[^>]*>a#2<\/a><\/td><td>No track: its parent is not a track<\/td><td>Dec 28, 9:05 AM PT<\/td><td>open<\/td>/,
  );
  assert.match(render(expected), /Nothing was added after the plan started\./);

  for (const fields of [
    { url: undefined },
    { url: 'https://' },
    { milestoned_at: undefined },
    { milestoned_at: '2026-02-30T17:00:00Z' },
    { track: undefined },
    { added: undefined },
    { added: 'false' },
  ]) {
    const unknown = render(expected, { ...newer, ...fields });
    const field = Object.keys(fields)[0];
    assert.match(unknown, /<b>–<\/b><span>Week&#39;s plan score<\/span>/, field);
    assert.match(unknown, /This week&#39;s plan<\/h2><p class="note">Not known:/, field);
    assert.doesNotMatch(unknown, /Nothing was added|; \d+ added/, field);
  }
});

test('a previous plan with only added entries has an unknown final score, not 0% or green', () => {
  const row = {
    table: 'cycle',
    milestone: 'This week',
    starts: '2026-12-28T16:00:00Z',
    due: '2027-01-03',
    item: 'a#1',
    title: 'One',
    url: 'https://github.com/o/r/issues/1',
    track: null,
    state: 'open',
    added: false,
  };
  const previous = {
    ...row,
    milestone: 'Last <week>',
    starts: '2026-12-21T16:00:00Z',
    due: '2026-12-27',
    item: 'a#2',
    url: 'https://github.com/o/r/issues/2',
    state: 'finished',
    closed_at: '2026-12-23T18:00:00Z',
    added: true,
    milestoned_at: '2026-12-22T18:00:00Z',
  };
  const plan = { generated_utc: at, rows: [track('plans#1', ''), item('a#1', 'plans#1', 'in progress', 1)] };
  const html = page({ ledger, plan, week: { generated_utc: at, rows: [row, previous] } }, now);
  assert.equal(tone(html), '#fde9c8');
  assert.match(
    html,
    /<\/div><\/div><div class="tiles"><div class="tile" style="background:#fde9c8"><b>–<\/b><span>Previous plan&#39;s final score<\/span><small>Last &#60;week&#62;: 0 of 0 expected finished<\/small>/,
  );
});

test('the burn-up leaves future actuals blank and reports late finishes without plotting them', () => {
  // The short plan crosses a clock change, and its start and first finish fall on the previous Pacific day.
  const row = (item: string, closed_at: string | null, added = false, state = closed_at ? 'finished' : 'open') => ({
    table: 'cycle',
    milestone: 'week',
    starts: '2026-03-04T07:00:00Z',
    due: '2026-03-08',
    item,
    title: item,
    url: `https://github.com/o/r/issues/${item.split('#')[1]}`,
    track: null,
    state,
    closed_at,
    added,
    milestoned_at: added ? '2026-03-04T07:10:00Z' : null,
  });
  const onTime = row('a#1', '2026-03-05T07:30:00Z');
  const rows = [
    onTime,
    row('a#2', null),
    row('a#3', '2026-03-04T07:31:00Z', true),
    row('a#4', '2026-03-04T07:32:00Z', false, 'not planned'),
  ];
  const show = (at: string, rows: ReturnType<typeof row>[]) => {
    const now = new Date(at);
    const generated_utc = new Date(now.getTime() - 60_000).toISOString();
    const html = page({ ledger, plan: {}, week: { generated_utc, rows } }, now);
    const chart = html.match(/<figure>[\s\S]*?<\/figure><p class="note">[^<]*<\/p>/)?.[0];
    assert.ok(chart);
    // The first series is actual, the second is pace. Each M/L is one plotted day.
    const paths = [...chart.matchAll(/<path d="([ML\d.,]+)"/g)].map((path) => path[1] ?? '');
    return { html, chart, paths, alternative: text(chart) };
  };

  // The first day has one visible dot, not a line into the future.
  const first = show('2026-03-04T07:45:00Z', [row('a#1', null), ...rows.slice(1)]);
  assert.match(first.chart, /<circle /);
  assert.equal(first.paths.length, 1);
  assert.equal(first.alternative, '0 of 3 finished by 2026-03-03; the straight pace needs 0\n');

  const running = show('2026-03-06T07:00:00Z', rows);
  assert.match(running.chart, />2026-03-03<.*>2026-03-08</);
  assert.match(running.html, /33%<\/b><span>Week&#39;s plan score<\/span><small>1 of 3 expected finished/);
  assert.deepEqual(
    running.paths.map((path) => path.match(/[ML]/g)?.length),
    [3, 6],
  );
  const heights = (running.paths[0] ?? '')
    .split(/[ML]/)
    .slice(1)
    .map((point) => point.split(',')[1]);
  assert.notEqual(heights[0], heights[1]);
  assert.equal(heights[1], heights[2]);
  assert.equal(running.alternative, '1 of 3 finished by 2026-03-05; the straight pace needs 1.2\n');

  const due = show('2026-03-09T06:45:00Z', rows);
  const late = show('2026-03-09T08:00:00Z', [onTime, row('a#2', '2026-03-09T07:30:00Z'), ...rows.slice(2)]);
  assert.deepEqual(late.paths, due.paths);
  assert.equal(
    late.alternative,
    '1 of 3 finished by 2026-03-08; the straight pace needs 3; 1 finished after the due day\n',
  );

  const malformed = page(
    { ledger, plan: {}, week: { generated_utc: '2026-03-06T06:59:00Z', rows: [onTime, row('a#2', 'not an instant')] } },
    new Date('2026-03-06T07:00:00Z'),
  );
  assert.match(malformed, /Not known: The week&#39;s plan record has a bad date\./);
  assert.doesNotMatch(malformed, /<figure>|not an instant/);
});

test("a plan past its due date with no later one started reads as ended, and a ledger value can't add markup", () => {
  const html = page(
    {
      ledger,
      plan: { generated_utc: at, rows: [] },
      week: {
        generated_utc: at,
        rows: [
          {
            table: 'cycle',
            milestone: '<script>x</script>',
            starts: '2026-12-14T17:00:00Z',
            due: '2026-12-20',
            item: 'a#1',
            title: 'a#1',
            url: 'https://example.org/issues/1',
            track: null,
            state: 'finished',
            closed_at: '2026-12-20T00:00:00Z',
            added: false,
          },
        ],
      },
    },
    now,
  );
  assert.match(html, /The last plan, ended/);
  assert.match(html, /ended 2026-12-20/);
  assert.doesNotMatch(html, /<script>/);
});

test("a missing week's plan record shows the score as not known, never as zero", () => {
  const html = page({ ledger, plan: { generated_utc: at, rows: [] } }, now);
  assert.match(html, /Week&#39;s plan score|Week's plan score/);
  assert.doesNotMatch(html, /0 of 0 expected/);
  assert.match(html, /This week(&#39;|')s plan<\/h2><p class="note">Not known/);
});

test('an incomplete week is never scored or listed, and a complete week lists only open expected issues in week-table order', () => {
  const cycle = (n: number, of: string | null) => ({
    table: 'cycle',
    milestone: 'This week',
    starts: '2026-12-28T16:00:00Z',
    due: '2027-01-03',
    item: `a#${n}`,
    title: `<Issue ${n}>`,
    url: ` HTTPS://example.org/issues/${n}?a=1&b=2 `,
    track: of,
    state: 'open',
    added: false,
  });
  const first = { ...track('plans#1', ''), title: 'Track & one' };
  const second = { ...track('plans#2', ''), title: 'Track two' };
  const closed = { track: first.track, state: 'finished', closed_at: at };
  const latest = [
    cycle(1, null),
    cycle(2, first.track),
    { ...cycle(3, second.track), milestoned_at: '2026-12-28T06:00:00Z' },
    { ...cycle(4, first.track), ...closed },
    { ...cycle(5, first.track), ...closed, state: 'not planned' },
    { ...cycle(6, second.track), added: true, milestoned_at: '2026-12-28T17:00:00Z' },
    { ...cycle(7, second.track), milestone: 'Next week', starts: '2027-01-04T16:00:00Z', due: '2027-01-10' },
  ];
  const show = (
    rows: object[] = latest,
    plan = {
      generated_utc: at,
      rows: [first, second, item('a#3', second.track, 'in progress', 1), item('a#2', first.track, 'in progress', 1)],
    },
  ) => page({ ledger, plan, week: { generated_utc: at, rows } }, now);
  const shown = show();
  const split = shown.indexOf('<h2>Left this week</h2>');
  assert.ok(split > shown.indexOf('This week</h2>'));
  assert.match(shown.slice(0, split), /Track two.*Track &#38; one.*No track: its parent is not a track/);
  const left = shown.slice(split, shown.indexOf('</table>', split));
  assert.match(left, /<th>Track<\/th><th>Issue<\/th><th>On the plan since<\/th>/);
  assert.deepEqual(
    [...left.matchAll(/<tr><td>(.*?)<\/td><td><a href="([^"]+)"[^>]*>(.*?)<\/a><\/td><td>(.*?)<\/td><\/tr>/g)].map(
      (row) => row.slice(1),
    ),
    [
      ['Track two', 'https://example.org/issues/3?a=1&#38;b=2', '&#60;Issue 3&#62;', '2026-12-27'],
      ['Track &#38; one', 'https://example.org/issues/2?a=1&#38;b=2', '&#60;Issue 2&#62;', '–'],
      ['No track', 'https://example.org/issues/1?a=1&#38;b=2', '&#60;Issue 1&#62;', '–'],
    ],
  );
  assert.equal((left.match(/<td>/g) ?? []).length, 9);
  assert.match(
    show([{ ...cycle(4, first.track), ...closed }]),
    /<h2>Left this week<\/h2><p>Every expected issue is finished\.<\/p>/,
  );

  assert.match(show([cycle(1, null)]), /<h2>Finished this week<\/h2><p>Nothing is finished yet\.<\/p>/);
  const notKnown = (html: string) => {
    assert.notEqual(tone(html), GOOD);
    assert.match(html, /Not known: The (?:week&#39;s )?plan record/);
    assert.doesNotMatch(html, /Left this week|Finished this week|expected finished|&#60;Issue/);
  };
  for (const fields of [{ title: undefined }, { title: '   ' }, { url: undefined }, { track: undefined }]) {
    notKnown(show([...latest, { ...cycle(8, first.track), ...fields }]));
  }
  for (const plan of [
    { generated_utc: '2026-12-27T17:50:00Z', rows: [first, second] },
    { generated_utc: at, rows: [first] },
    { generated_utc: at, rows: [first, { ...second, title: ' ' }] },
    { generated_utc: at, rows: [first, second, { ...second, title: 'Conflicting title' }] },
  ]) {
    notKnown(show(latest, plan));
  }
});

test('an item whose GitHub blockers have all closed no longer reads as waiting, and no blocker name links to another issue', () => {
  const html = page(
    {
      ledger,
      plan: {
        generated_utc: at,
        rows: [
          track('plans#1', '2027-01-03'),
          item('a#1', 'plans#1', 'in progress', 1),
          {
            ...item('a#2', 'plans#1', 'waiting', 2),
            waits_for: 'a new owner',
            blocked_by: [{ item: 'b#7', url: 'https://github.com/example/b/issues/7', open: false }],
          },
          {
            ...item('a#3', 'plans#1', 'not started', 3),
            blocked_by: [{ item: 'b#8', url: 'https://github.com/example/b/issues/8', open: true }],
          },
          {
            ...item('a#4', 'plans#1', 'not started', 4),
            blocked_by: [
              { item: 'b#8', url: 'https://github.com/example/b/issues/8', open: true },
              { item: 'b#9', url: 'https://github.com/example/b/issues/9', open: true },
            ],
          },
        ],
      },
    },
    now,
  );
  assert.match(html, /<b>2<\/b><span>Items waiting<\/span>/);
  assert.match(html, /<a href="https:\/\/github.com\/example\/b\/issues\/8"[^>]*>blocked by b#8 \(open\)<\/a>/);
  assert.match(html, /<summary>blocked by 2 open issues<\/summary>blocked by b#8 \(open\), b#9 \(open\)/);
  assert.doesNotMatch(html, /issues\/8"[^>]*>blocked by b#8 \(open\), b#9/);
  assert.doesNotMatch(html, /a#2<\/td><td>waits for/);
});

test('the 7-day count per track counts an item once and reads not known on a stale record, never 0', () => {
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = [
    track('plans#1', '2027-01-03'),
    { ...item('a#1', 'plans#1', 'done', 1), moved_at: ago(2) },
    { ...item('a#2', 'plans#1', 'done', 2), moved_at: ago(4) },
    { ...item('a#3', 'plans#1', 'done', 3), moved_at: ago(9) },
    { ...item('a#4', 'plans#1', 'done', 4), moved_at: ago(1) },
    { ...item('a#4', 'plans#1', 'done', 4), moved_at: ago(3) },
    item('a#5', 'plans#1', 'in progress', 5),
    track('plans#2', '2027-01-03'),
    item('b#1', 'plans#2', 'in progress', 1),
  ];
  const cell = (html: string, id: string) => {
    const row = html.split('<tr').find((one) => one.includes(`>${id}<`)) ?? '';
    return [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1])[4];
  };
  const fresh = page({ ledger, plan: { generated_utc: at, rows } }, now);
  assert.equal(cell(fresh, 'plans#1'), '3');
  assert.equal(cell(fresh, 'plans#2'), '0');
  assert.ok(!fresh.includes('Done in the last 7 days'));
  const stale = new Date(now.getTime() + 2 * 3_600_000 + 600_000);
  const old = page(
    { ledger: { ...ledger, valid_until: stale.toISOString() }, plan: { generated_utc: at, rows } },
    stale,
  );
  assert.ok(old.includes('Not known: the plan record is not current.'));
  assert.equal(cell(old, 'plans#1'), undefined);
});
