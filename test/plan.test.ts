import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/plan.ts';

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

test("the week's score counts an issue closed as not planned as expected and leaves an added one out", () => {
  const row = (item: string, of: string, state: string, added = false) => ({
    table: 'cycle',
    milestone: '7-day plan 2026-12-28',
    starts: '2026-12-28T16:00:00Z',
    due: '2027-01-03',
    item,
    title: item,
    track: of || null,
    state,
    closed_at: state === 'open' ? null : '2026-12-28T17:00:00Z',
    added,
  });
  const html = page(
    {
      ledger,
      plan: { generated_utc: at, rows: [track('plans#1', '2027-01-03'), item('a#1', 'plans#1', 'in progress', 1)] },
      week: {
        generated_utc: at,
        rows: [
          row('a#1', 'plans#1', 'finished'),
          row('a#2', 'plans#1', 'not planned'),
          row('a#3', 'plans#1', 'finished', true),
          row('a#4', '', 'open'),
          // Next week's plan, made early: not in force until it starts.
          {
            ...row('a#9', 'plans#1', 'finished'),
            milestone: 'next <b>week</b>',
            starts: '2027-01-04T17:00:00Z',
            due: '2027-01-10',
          },
        ],
      },
    },
    now,
  );
  assert.match(html, /1 of 3 expected finished \(33%\); 1 of 1 added finished/);
  assert.match(html, /plans#1<\/td><td>2<\/td><td>1<\/td><td>50%<\/td><td>1<\/td><td>1<\/td>/);
  assert.match(html, /No track: its parent is not a track/);
  assert.doesNotMatch(html, /next &lt;b&gt;week/);
});

test('left this week lists open expected issues in the week table track order, and is left out when the week record is not known', () => {
  const cycle = (item: string, track: string | null, state: string, extra: Record<string, unknown> = {}) => ({
    table: 'cycle',
    milestone: '7-day plan 2026-12-28',
    starts: '2026-12-28T16:00:00Z',
    due: '2027-01-03',
    item,
    title: `Title ${item}`,
    url: `https://github.com/example/a/issues/${item.slice(2)}`,
    track,
    state,
    closed_at: state === 'open' ? null : '2026-12-28T17:00:00Z',
    added: false,
    milestoned_at: '2026-12-28T16:05:00Z',
    ...extra,
  });
  const plan = {
    generated_utc: at,
    rows: [
      { ...track('plans#1', '2027-01-03'), title: 'Track one' },
      item('a#1', 'plans#1', 'in progress', 1),
      { ...track('plans#2', '2027-01-03'), title: 'Track two' },
      item('a#3', 'plans#2', 'in progress', 1),
    ],
  };
  const html = page(
    {
      ledger,
      plan,
      week: {
        generated_utc: at,
        rows: [
          cycle('a#1', 'plans#1', 'finished', { title: 'Finished one' }),
          cycle('a#2', 'plans#1', 'open', { title: 'Open <one>' }),
          cycle('a#3', 'plans#2', 'open', { title: 'Open two', milestoned_at: '2026-12-29T03:00:00Z' }),
          cycle('a#4', 'plans#2', 'open', { title: 'Added open', added: true }),
          cycle('a#5', null, 'open', { title: 'Open no track', milestoned_at: null }),
          cycle('a#6', 'plans#1', 'not planned', { title: 'Not planned' }),
          cycle('a#7', 'plans#1', 'open', { title: 'Added track', added: true }),
          cycle('a#9', 'plans#1', 'open', {
            title: 'Next week open',
            milestone: 'next week',
            starts: '2027-01-04T17:00:00Z',
            due: '2027-01-10',
          }),
        ],
      },
    },
    now,
  );
  const start = html.indexOf('<h2>Left this week</h2>');
  assert.ok(start >= 0);
  const left = html.slice(start, html.indexOf('</table>', start) + '</table>'.length);
  const place = (title: string) => left.indexOf(title);
  assert.ok(place('Open two') >= 0 && place('Open two') < place('Open &#60;one&#62;'));
  assert.ok(place('Open &#60;one&#62;') < place('Open no track'));
  assert.match(
    left,
    /<td>Track two<\/td><td><a href="https:\/\/github\.com\/example\/a\/issues\/3"[^>]*>Open two<\/a><\/td><td>2026-12-28<\/td>/,
  );
  assert.match(
    left,
    /<td>No track<\/td><td><a href="https:\/\/github\.com\/example\/a\/issues\/5"[^>]*>Open no track<\/a><\/td><td>–<\/td>/,
  );
  assert.doesNotMatch(left, /T\d\d:\d\d/);
  for (const gone of ['Finished one', 'Added open', 'Added track', 'Not planned', 'Next week open']) {
    assert.ok(!left.includes(gone), gone);
  }
  const empty = page(
    {
      ledger,
      plan,
      week: { generated_utc: at, rows: [cycle('a#1', 'plans#1', 'finished')] },
    },
    now,
  );
  assert.match(empty, /<h2>Left this week<\/h2><p>Every expected issue is finished\.<\/p>/);
  const unknown = page(
    {
      ledger,
      plan,
      week: { generated_utc: at, rows: [cycle('a#2', 'plans#1', 'open', { milestone: '' })] },
    },
    now,
  );
  assert.match(unknown, /Not known: The week(?:&#39;|')s plan record has a row with no milestone or no item\./);
  assert.doesNotMatch(unknown, /Left this week|Every expected issue is finished\./);
  const incomplete = page(
    {
      ledger,
      plan,
      week: {
        generated_utc: at,
        rows: [
          cycle('a#2', 'plans#1', 'open', { url: undefined }),
          cycle('a#8', 'plans#1', 'open', { title: undefined }),
        ],
      },
    },
    now,
  );
  const leftStart = incomplete.indexOf('<h2>Left this week</h2>');
  const next = incomplete.indexOf('<h2>', leftStart + 1);
  const noList = incomplete.slice(leftStart, next === -1 ? undefined : next);
  assert.match(noList, /<p class="note">Not known: /);
  assert.doesNotMatch(noList, /<table|a#2|a#8|Title/);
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
