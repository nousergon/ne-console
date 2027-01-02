import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page as plan } from '../src/plan.ts';
import { page } from '../src/sprints.ts';

const now = new Date('2026-12-30T18:00:00Z');
const generated_utc = now.toISOString();
const url = 'https://example.org/plan';
const counts = {
  planned: 8,
  added: 2,
  finished: 5,
  not_planned: 1,
  moved: 2,
  left: 0,
  open: 2,
  ad_hoc: 3,
  ad_hoc_finished: 2,
};
const running = {
  week: 'Sprint 2',
  title: 'Current plan',
  url,
  starts: '2026-12-30T08:00:00Z',
  due: '2027-01-05',
  closed_at: null,
  retro: null,
  note: null,
  counts,
  tracks: [],
  items: [],
  ad_hoc: [],
};
const closed = {
  ...running,
  week: 'Sprint 1',
  title: 'Past plan',
  starts: '2026-12-23T08:00:00Z',
  due: '2026-12-29',
  closed_at: '2026-12-29T22:00:00Z',
  retro: 'Start earlier',
  note: 'Short week',
};
// A sprint that ended just now lists its items in full; a running one sends its reader to Plan.
const ended = { ...running, closed_at: generated_utc };
const track = {
  track: 'tasks#1',
  title: 'Delivery',
  url,
  focus: true,
  goal: 'Send reports',
  by_sunday: null,
  priorities: [{ text: 'Check totals', state: 'done' }],
};
const item = {
  item: 'work#1',
  title: 'Report',
  url,
  track: track.track,
  added: false,
  was_ad_hoc: false,
  state: 'moved',
  why: "waits for Friday's data",
};
const extra = {
  item: 'work#4',
  title: 'Repair',
  url,
  track: null,
  state: 'open',
  opened: '2026-12-21',
  begun: false,
  verdict: null,
  why: null,
};
const show = (...rows: unknown[]) => page({ generated_utc, rows }, now);

test('the first sprint repeats neither its name nor its dates and needs no previous score', () => {
  const title = 'Sprint 1: 2026-12-30 to 2027-01-04';
  const body = show({ ...running, week: 'Sprint 1', title, due: '2027-01-04' });
  assert.equal(body.match(/<h2>(.*?)<\/h2>/)?.[1]?.replace(/<[^>]+>/g, ''), title);
  assert.match(body, /Started Dec 30, 12 AM PT/);
  assert.equal(body.match(/2026-12-30/g)?.length, 1);
  assert.match(body, /background:#f3f4f6"><b>none ended yet<\/b><span>Finished last sprint/);
});

test('a reference to Sprint 10 cannot hide the Sprint 1 label', () => {
  const body = show({ ...closed, title: 'Planning for Sprint 10' });
  assert.match(body, /<h2>Sprint 1 — .*Planning for Sprint 10/);
});

test('a partial match before the sprint name does not duplicate the label', () => {
  const body = show({ ...closed, title: 'Sprint 10 follows Sprint 1' });
  assert.match(body, /<h2><a [^>]*>Sprint 10 follows Sprint 1<\/a>: Dec 23, 12 AM PT to 2026-12-29<\/h2>/);
});

function cycle(sprint: typeof running | typeof closed, n: number, added: boolean, state: string) {
  return {
    table: 'cycle',
    milestone: sprint.title,
    starts: sprint.starts,
    due: sprint.due,
    item: `work#${n}`,
    title: 'Report',
    url: `${url}/${n}`,
    track: null,
    added,
    milestoned_at: added ? sprint.starts : null,
    state,
    closed_at: state === 'open' ? null : (sprint.closed_at ?? sprint.starts),
  };
}

test('snapshot totals cannot change the planned score or move the start to the next Pacific day', () => {
  const starts = '2026-12-31T02:00:00Z';
  const at = new Date('2027-01-01T12:00:00Z');
  const sprint = { ...running, starts, counts: { ...counts, planned: 123, added: 47, finished: 122, open: 45 } };
  const rows = Array.from({ length: 167 }, (_, i) => {
    const added = i >= 120;
    const finished = added ? i - 120 < 33 : i < 89;
    return cycle(sprint, i, added, finished ? 'finished' : i === 153 ? 'not planned' : 'open');
  });
  const week = { generated_utc: at.toISOString(), rows };
  const sprints = { generated_utc: at.toISOString(), rows: [sprint] };
  const sprintPage = page(sprints, at, week);
  const planPage = plan({ ledger: {}, plan: {}, week, sprints }, at);
  assert.match(sprintPage, /Dec 30, 6 PM PT to 2027-01-05/);
  assert.match(planPage, /Started Dec 30, 6 PM PT/);
  for (const body of [sprintPage, planPage]) {
    assert.match(body, /89 of 120 planned finished \(74%\); 33 of 47 added/);
    assert.doesNotMatch(body, /122 of 170|123 planned/);
  }
});

test('neither page scores a sprint when either record is unreadable', () => {
  const week = { generated_utc, rows: [cycle(closed, 1, false, 'finished')] };
  const sprints = { generated_utc, rows: [closed] };
  for (const [record, cycle] of [
    [{}, week],
    [{ generated_utc, rows: [{ ...closed, starts: running.starts }] }, week],
    [{ generated_utc, rows: [closed, { ...running, starts: closed.starts }] }, week],
    [{ ...sprints, generated_utc: '2026-12-30T15:00:00Z' }, week],
    [sprints, { ...week, generated_utc: '2026-12-30T15:00:00Z' }],
    [sprints, { ...week, generated_utc: '2026-12-30T15:00:00Z', valid_until: generated_utc }],
    [sprints, { ...week, generated_utc: '2026-12-30T19:00:00Z' }],
    [sprints, {}],
    [sprints, { generated_utc, rows: [{}] }],
  ] as const) {
    const body = page(record, now, cycle);
    assert.match(body, /<b>not known<\/b><span>Finished last sprint/);
    assert.doesNotMatch(body, /of \d+ planned finished/);
    assert.match(
      plan({ ledger: {}, plan: {}, week: cycle, sprints: record }, now),
      /<b>–<\/b><span>Week&#39;s plan score/,
    );
  }
});

test('the running sprint comes first but never supplies the last closed score', () => {
  const week = {
    generated_utc,
    rows: [
      cycle(running, 1, false, 'finished'),
      cycle(closed, 1, false, 'finished'),
      cycle(closed, 2, false, 'open'),
      cycle(closed, 3, false, 'not planned'),
    ],
  };
  const body = page({ generated_utc, rows: [closed, running] }, now, week);
  assert.match(body, /<b>2<\/b><span>Sprints recorded/);
  assert.match(body, /<b>33%<\/b><span>Finished last sprint/);
  assert.match(
    body,
    /Current plan.*Dec 30, 12 AM PT to 2027-01-05.*still running.*Past plan.*1 of 3 planned finished \(33%\)/,
  );
  assert.match(body, /5 finished, 1 dropped, 2 moved, 0 left, 2 open/);
  assert.match(body, /Retro: Start earlier.*Note: Short week/);
  assert.doesNotMatch(show(running), /Retro:|Note:|counts disagree/);
});

test('added finishes, moved reasons and dropped work stay with their own track', () => {
  const body = show({
    ...ended,
    tracks: [track, { ...track, track: 'tasks#2', title: 'Cleanup', focus: false }],
    items: [
      item,
      { ...item, item: 'work#2', state: 'finished', added: true, was_ad_hoc: true, why: null },
      { ...item, item: 'work#3', track: 'tasks#2', state: 'not planned', why: null },
      { ...item, item: 'work#5', title: 'Other', track: null },
    ],
  });
  assert.match(body, /<details><summary>.*Delivery.*1 planned, 1 finished.*should be true by Sunday: not written/);
  assert.match(
    body,
    /moved — waits for Friday&#39;s data.*finished \(began ad hoc\).*Send reports.*Check totals — done<\/li><\/ul><\/details>/,
  );
  assert.match(body, /Small jobs.*Cleanup.*dropped — no reason given.*Not on a track.*Other/);
  assert.doesNotMatch(body, /Other tracks/);
});

test('a track outside the plan cannot hide the sprint or mix its issues with untracked work', () => {
  const body = show({
    ...ended,
    tracks: [{ ...track, focus: false }],
    items: [
      { ...item, track: 'tasks#9' },
      { ...item, item: 'work#2', title: 'Patch', track: 'tasks#3<&' },
      { ...item, item: 'work#3', title: 'Repair', track: 'tasks#9' },
      { ...item, item: 'work#4', title: 'First loose', track: '' },
      { ...item, item: 'work#5', title: 'Second loose', track: null },
    ],
  });
  assert.doesNotMatch(body, /malformed/);
  assert.match(body, /Small jobs.*Delivery.*<h3>Other tracks<\/h3><h4>tasks#3&#60;&#38;<\/h4><ul>.*Patch/);
  assert.match(body, /Patch.*<h4>tasks#9<\/h4><ul>.*Report.*Repair.*Not on a track.*First loose.*Second loose/);
});

test('an issue that left or moved stays visible both on its track and beside the plan', () => {
  for (const state of ['left', 'moved']) {
    const body = show({
      ...ended,
      tracks: [track],
      items: [{ ...item, state }],
      ad_hoc: [{ ...extra, item: item.item, title: item.title }],
    });
    assert.match(body, new RegExp(`Delivery.*Report</a> — ${state}.*Beside the plan.*Report</a> — open`));
  }
});

test('an open planned issue cannot also appear beside the plan', () => {
  const items = [{ ...item, item: extra.item, state: 'open' }];
  assert.match(show({ ...running, items, ad_hoc: [extra] }), /malformed/);
});

test('a repeated issue within either list is malformed', () => {
  assert.match(show({ ...running, items: [item, item] }), /malformed/);
  assert.match(show({ ...running, ad_hoc: [extra, extra] }), /malformed/);
});

test('unbegun issues remain visible oldest first without inflating the begun count or finished share', () => {
  const ad_hoc = [
    { ...extra, item: 'work#5', title: 'Newer', opened: '2026-12-29', begun: true },
    extra,
    {
      ...extra,
      item: 'work#6',
      title: 'Patch',
      begun: true,
      state: 'finished',
      verdict: 'planned',
      why: 'Predictable',
    },
    { ...extra, item: 'work#7', title: 'Outage', begun: true, state: 'finished', verdict: 'ad hoc' },
  ];
  const body = show({ ...ended, ad_hoc });
  assert.match(body, /Beside the plan: 3 issues, 2 finished, 29% of the 7 finished/);
  assert.match(body, /Should have been planned.*Patch.*finished — no track — Predictable.*Rightly ad hoc.*Outage/);
  assert.match(body, /Not judged yet.*Repair.*open for 9 days.*Newer.*open for 1 day/);
  assert.match(show({ ...closed, ad_hoc }), /Repair.*open for 8 days/);
});

test('unreadable, stale or partial records cannot report a sprint count or a previous score', () => {
  for (const [body, reason] of [
    [page({}, now), /could not be read/],
    [page({ generated_utc: '2026-12-30T15:00:00Z', rows: [closed] }, now), /out of date/],
    [page({ generated_utc: '2026-12-30T15:00:00Z', valid_until: generated_utc, rows: [closed] }, now), /out of date/],
    [page({ generated_utc: '2026-12-31T18:00:00Z', rows: [closed] }, now), /malformed/],
    [show(closed, closed), /malformed/],
    [show(running, { ...closed, closed_at: null }), /malformed/],
    [show(closed, { ...running, counts: { planned: 1 } }), /malformed/],
    [show({ ...running, items: [{ ...item, track: 7 }] }), /malformed/],
  ] as const) {
    assert.match(body, /The sprints are not known/);
    assert.match(body, reason);
    assert.equal(body.match(/<b>not known<\/b>/g)?.length, 2);
    assert.doesNotMatch(body, /Past plan/);
  }
});

test('inconsistent results are shown with a warning', () => {
  assert.match(show({ ...closed, counts: { ...counts, left: 4 } }), /4 left, 2 open.*counts disagree/);
});

test('record text cannot inject markup and credentialed or non-HTTPS links stay plain', () => {
  const body = show({
    ...running,
    title: '<b>Plan</b>',
    tracks: [{ ...track, url: 'https://user@example.org/' }],
    items: [{ ...item, url: 'javascript:bad()', why: '<script>' }],
    ad_hoc: [{ ...extra, url: 'https://:pass@example.org/' }],
  });
  assert.match(body, /href="https:\/\/example.org\/plan".*&#60;b&#62;Plan/);
  assert.doesNotMatch(body, /user@|pass@|javascript:|<script>/);
});

test('a running sprint shows a count per track and a link to Plan, never its items', () => {
  const tracks = [track, { ...track, track: 'tasks#2', title: 'Cleanup', focus: false }];
  const of = (key: string, planned: number, finished: number, added = 0) => [
    ...Array.from({ length: planned }, (_, n) => ({
      ...item,
      item: `${key}-${n}`,
      title: `Item ${key} ${n}`,
      track: key,
      state: n < Math.min(finished, planned) ? 'finished' : 'open',
      why: null,
    })),
    ...Array.from({ length: added }, (_, n) => ({
      ...item,
      item: `${key}+${n}`,
      title: `Added ${key} ${n}`,
      track: key,
      added: true,
      state: 'finished',
      why: null,
    })),
  ];
  const items = [...of('tasks#1', 20, 17), ...of('tasks#2', 18, 18, 1)];
  const sprint = {
    ...running,
    counts: { ...counts, planned: 38, added: 1, finished: 36, not_planned: 0, moved: 0, open: 3 },
    tracks,
    items,
  };
  const body = show(sprint, { ...closed, tracks, items: of('tasks#1', 1, 0) });
  const live = body.slice(0, body.indexOf('Past plan'));
  assert.match(live, /Delivery<\/a><\/td><td>20<\/td><td>17<\/td>.*Cleanup<\/a><\/td><td>18<\/td><td>19<\/td>/);
  assert.match(live, /href="\/p\/plan"/);
  assert.doesNotMatch(live, /Item tasks#1 0/);
  assert.match(body.slice(body.indexOf('Past plan')), /Item tasks#1 0/);
  assert.match(show({ ...sprint, closed_at: generated_utc }), /Item tasks#1 0/);
});
