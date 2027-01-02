import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWN, serve } from '../src/main.ts';
import { text } from '../src/text.ts';
import { gather, LEDGER_ROWS, limits, MIN_SAMPLES, page, slice } from '../src/work.ts';

const now = new Date('2026-12-26T20:00:00Z');
const SHIPRU = 'sample/shipru.json';
const at = '2026-12-26T19:55:00Z';

test('Home, Work and Shipru share one read even when the board was opened later', async () => {
  let gets = 0;
  const records = {
    sources: { shipru: SHIPRU },
    s3: {
      list: async () => [],
      get: async (key: string) => {
        if (key !== SHIPRU) throw new Error('NoSuchKey');
        return JSON.stringify({
          ran_at: at,
          generated_utc: at,
          rows: [
            { table: 'feed', worker: 'ok' },
            { table: 'issue', item: `o/run#${++gets}`, stage: 'drafting', ended: null },
          ],
        });
      },
    },
  };
  const render = async (slug: string, seconds: number) => {
    const page = OWN[slug];
    assert.ok(page);
    return page(records, new Date(now.getTime() + seconds * 1000), () => {}, new URLSearchParams());
  };
  assert.match(await render('home', 0), /run#1/);
  assert.equal(gets, 1);
  assert.match(await render('work', 10), /run#1/);
  assert.equal(gets, 1);
  assert.match(await render('shipru', 31), /run#2/);
  assert.match(await render('work', 31), /run#2/);
  assert.equal(gets, 2);
  assert.match(await render('work', 62), /run#3/);
  assert.equal(gets, 3);
});

test('time colours stay off until a step has enough measured times, so a guess never turns a card red', () => {
  const few = Array.from({ length: MIN_SAMPLES - 1 }, () => 10);
  assert.deepEqual(limits({ working: few, review: [] }), {});
  assert.deepEqual(limits({ working: [...few, 10], review: [] }).working, { amber: 10, red: 20, n: MIN_SAMPLES });
});

test('unlisted tracks join other work and only flagged cards say ad hoc', () => {
  const found = {
    ledger: {
      generated_utc: at,
      rows: [
        { table: 'track', track: 'B', title: 'Second', rank: 2, state: 'closed' },
        { table: 'track', track: 'plans#1', title: 'First', rank: 1 },
        { table: 'item', item: 'a#1', state: 'in progress', moved_at: at, track: 'B' },
        { table: 'item', item: 'a#2', state: 'in progress', moved_at: at, track: 'plans#1' },
        { table: 'item', item: 'tracker#6', state: 'done', moved_at: at, track: '' },
      ],
    },
    shipru: {
      generated_utc: at,
      rows: [
        { table: 'issue', item: 'o/tracker#5:o/b', stage: 'drafting', taken: at },
        { table: 'issue', item: 'o/app#3', stage: 'drafting', track: 'z#1', ad_hoc: true },
        // Closed by the ledger after Shipru last moved it, still outside every track.
        {
          table: 'issue',
          item: 'o/tracker#6:o/b',
          stage: 'drafting',
          taken: '2026-12-26T18:00:00Z',
          stage_minutes: 100,
        },
      ],
    },
    gen: {},
  };
  const html = page(found, now);
  const selected = page(found, now, undefined, new URLSearchParams('leads=B'));
  assert.equal(selected.match(/card tinted/g)?.length, 1);
  assert.match(selected, /class="card tinted"[^>]*><a [^>]*>a#1</);
  const only = page(found, now, undefined, new URLSearchParams('leads=B&only=1'));
  assert.match(only, /a#1/);
  assert.doesNotMatch(only, /a#2|app#3|tracker#/);
  assert.match(text(html), /First .*Second .*Other fixes and improvements 0 to do · 2 in progress/);
  assert.match(text(html), /a#1 Second · Direct/);
  assert.match(text(html), /tracker#5 Other fixes and improvements .*tracker#6 Other fixes and improvements/);
  assert.match(html, /app#3<\/a><small>z#1 · Shipru · time not recorded · ad hoc<\/small>/);
  assert.equal(html.match(/ · ad hoc/g)?.length, 1);
});

test('switching holders keeps selections even when no selected card is visible', () => {
  const found = {
    ledger: {
      generated_utc: at,
      rows: [
        { table: 'track', track: 'B' },
        { table: 'item', item: 'app#1', track: 'B', state: 'waiting' },
      ],
    },
    shipru: { generated_utc: at, rows: [{ table: 'issue', item: 'app#2', stage: 'drafting' }] },
    gen: { generated_utc: at, rows: [] },
  };
  const direct = page(found, now, 'Direct', new URLSearchParams('leads=B,other&only=1'));
  assert.doesNotMatch(direct, /Invalid lead selection/);
  assert.match(direct, /href="\?who=direct&#38;leads=other&#38;only=1">B<.*card tinted/);
  const shipru = page(found, now, 'Shipru', new URLSearchParams('leads=B&only=1'));
  assert.doesNotMatch(shipru, /Invalid lead selection|app#2/);
  assert.match(shipru, /No work on the board/);
});

test('a plain track key cannot select another box or split a selection', () => {
  const rows = ['other', 'plans-9', 'plans#9', 'a,b', ''].flatMap((track, i) => [
    ...(track ? [{ table: 'track', track, rank: i }] : []),
    { table: 'item', track, item: `app#${i}`, state: 'waiting' },
  ]);
  const found = { ledger: { generated_utc: at, rows }, shipru: {}, gen: {} };
  const links = [...page(found, now).matchAll(/class="lead [^>]*href="\?([^"]+)"/g)];
  assert.equal(links.length, 5);
  for (const [i, link] of links.entries()) {
    const query = new URLSearchParams(link[1]);
    query.set('only', '1');
    assert.deepEqual(text(page(found, now, undefined, query)).match(/app#\d/g), [`app#${i}`]);
  }
});

test('old track links cannot filter work or persist through a refresh', async () => {
  const generated_utc = new Date().toISOString();
  const records = new Map([
    [
      LEDGER_ROWS,
      {
        generated_utc,
        rows: [
          { table: 'track', track: 'plan', title: 'Plan track' },
          { table: 'track', track: 'unused', title: 'Unused track' },
          { table: 'item', item: 'a#1', state: 'in progress', track: 'plan' },
        ],
      },
    ],
    [
      SHIPRU,
      {
        generated_utc,
        rows: [
          { table: 'issue', item: 'o/run#1', stage: 'drafting', track: 'gen#1' },
          { table: 'issue', item: 'o/untracked#1', stage: 'drafting' },
        ],
      },
    ],
  ]);
  const server = serve(() => {}, '/next', {
    sources: { shipru: SHIPRU },
    s3: {
      list: async () => [],
      get: async (key) => {
        const record = records.get(key);
        if (!record) throw new Error('NoSuchKey');
        return JSON.stringify(record);
      },
    },
  });
  const get = (query: string, format = 'p'): Promise<string> =>
    new Promise((resolve, reject) => {
      let status = 0;
      server.emit(
        'request',
        { url: `/next/${format}/work?${query}` },
        {
          writeHead(code: number) {
            status = code;
            return this;
          },
          end(body: string) {
            if (status === 200) resolve(body);
            else reject(new Error(`Work returned ${status}`));
          },
        },
      );
    });

  const all = await get('track=plan');
  assert.match(all, /Plan track.*a#1.*run#1.*untracked#1/);
  assert.doesNotMatch(all, /Unused track|No such track|Track:|track=/);
  const plain = await get('track=plan', 'text');
  assert.match(plain, /a#1 Plan track · Direct.*run#1 gen#1 · Shipru .*untracked#1 Other fixes and improvements/);
  const byHolder = await get('who=shipru&track=gen%231-rejected');
  assert.match(byHolder, /fetch\("\/next\/own\/work\?who=shipru"\)/);
  assert.doesNotMatch(byHolder, /Plan track|rejected/);
  const selection = await get('leads=other&only=1');
  assert.match(selection, /fetch\("\/next\/own\/work\?leads=other&only=1"\)/);
  assert.match(selection, /run#1.*untracked#1/);
  assert.doesNotMatch(selection, /a#1/);
});

test('a board with no card record read says its counts are not known, never that nothing is in progress', () => {
  const html = page({ ledger: {}, shipru: {}, gen: { generated_utc: at, rows: [] } }, now);
  assert.match(html, /Not known: no record of work could be read/);
  assert.doesNotMatch(html, /<b>0<\/b><span>In progress or in review/);
  assert.doesNotMatch(html, /The the /);
});

test("a runner queued on a plan item keeps the item's open GitHub blocker, so the board never shows it free to start", () => {
  const { work } = gather(
    {
      ledger: {
        generated_utc: at,
        rows: [
          {
            table: 'item',
            item: 'a#3',
            state: 'not started',
            moved_at: at,
            track: 't',
            blocked_by: [{ item: 'b#8', url: 'https://github.com/example/b/issues/8', open: true }],
          },
        ],
      },
      shipru: { generated_utc: at, rows: [{ table: 'issue', item: 'o/a#3:o/b', stage: 'ready', taken: at }] },
      gen: {},
    },
    now,
  );
  assert.deepEqual(
    work.map((one) => [one.who, one.key, one.blocked]),
    [['Shipru', 'a#3', 'blocked by b#8 (open)']],
  );
});

for (const waits of ['proofreading', 'proof:', 'proof:pending']) {
  test(`waiting for "${waits}" without blockers stays in To do with its reason`, () => {
    const rows = [{ table: 'item', item: 'a#4', state: 'waiting', waits_for: waits, moved_at: at }];
    const { work } = gather({ ledger: { generated_utc: at, rows }, shipru: {}, gen: {} }, now);
    assert.equal(work[0]?.step, 'waiting');
    assert.equal(work[0]?.blocked, `waits for ${waits}`);
  });

  test(`a plan item waiting for "${waits}" whose GitHub blockers have all closed shows as to do, never still waiting`, () => {
    const { work } = gather(
      {
        ledger: {
          generated_utc: at,
          rows: [
            {
              table: 'item',
              item: 'a#4',
              state: 'waiting',
              waits_for: waits,
              moved_at: at,
              track: 't',
              blocked_by: [{ item: 'b#9', url: 'https://github.com/example/b/issues/9', open: false }],
            },
          ],
        },
        shipru: {},
        gen: {},
      },
      now,
    );
    assert.deepEqual(
      work.map((one) => [one.key, one.step, one.blocked]),
      [['a#4', 'waiting', undefined]],
    );
  });
}

const lead = { table: 'lead_run', track: 'sample/plans#9', taken: at, step: 'working' };
const listed = ['plans#9', 'a#1', 'b#1', 'c#1', 'd#1'].flatMap((track, i) => [
  { table: 'track', track, title: track },
  { table: 'item', track, item: `task#${i}`, state: 'waiting' },
]);
const leadsPage = (rows: object[], items: object[] = listed, shipru = {}) =>
  page({ gen: { generated_utc: at, rows }, ledger: { generated_utc: at, rows: items }, shipru }, now).split(
    '<h2>Board',
  )[0] ?? '';

const review = { table: 'review', first: true, whose: 'own', refused: false, at, item: 'sample/app#1' };

test('older plans count once and unrelated drafts count only in the seven-day comparison', () => {
  const planned = Array.from({ length: 6 }, (_, i) => `sample/app#${i + 1}`);
  const old = '2026-12-17T20:00:00Z';
  const shown = leadsPage(
    [
      { ...lead, planned: ['sample/app#1', 'app#7', 'sample/app#7:sample/lib'] },
      { ...lead, taken: old, planned },
      { ...lead, track: 'sample/trial#1', planned },
    ],
    listed,
    {
      generated_utc: at,
      rows: [
        ...planned.map((item, i) => ({ ...review, item: i === 1 ? `${item}:sample/lib` : item, refused: i === 0 })),
        { ...review, item: 'sample/app#7' },
        { ...review, at: old, refused: true },
        { ...review, whose: 'threads' },
        { ...review, first: false },
        { ...review, at: undefined },
        { ...review, first: undefined },
        { ...review, refused: undefined },
      ],
    },
  );
  assert.match(shown, /own drafts: 6 of 7 \(86%\)/);
  assert.match(shown, /<td>plans#9<\/td><td>5 of 6 \(83%\)<\/td>/);
  assert.doesNotMatch(shown, /trial/);
});

test('two drafts count separately and low issues stay with their own track even without a draft', () => {
  const low = { table: 'issue', complexity: 'low', ended: at };
  const shown = leadsPage(
    [
      { ...lead, planned: ['sample/app#1', 'sample/app#2', 'sample/app#3', 'sample/app#4', 'sample/app#7'] },
      { ...lead, track: 'sample/a#1', planned: ['sample/app#5', 'sample/app#6', 'sample/app#8'] },
    ],
    listed,
    {
      generated_utc: at,
      rows: [
        review,
        { ...review, item: 'sample/app#7', refused: true },
        { ...review, item: 'sample/app#8' },
        { ...review, item: 'sample/app#8', refused: true },
        { ...review, item: 'sample/app#2' },
        { ...low, item: 'sample/app#3', stage: 'landed' },
        { ...low, item: 'sample/app#4', stage: 'stopped' },
        { ...low, item: 'sample/app#5', stage: 'already_done' },
        { ...low, item: 'sample/app#6', stage: 'withdrawn' },
        { ...low, item: 'sample/app#1', stage: 'landed', ended: '2026-12-17T20:00:00Z' },
      ],
    },
  );
  assert.match(shown, /own drafts: 3 of 5 \(60%\)/);
  assert.match(shown, /<td>plans#9<\/td><td>2 of 3<\/td><td>1 built, 1 stopped/);
  assert.match(shown, /<td>a#1<\/td><td>1 of 2<\/td><td>1 built, 1 stopped/);
  assert.match(shown, /<b>1<\/b><span>Landed, last 24 hours/);
});

test('an unreadable Shipru record cannot turn missing reviews into zero passes', () => {
  const shown = leadsPage([lead]);
  assert.match(shown, /First reviews are not known\. The Shipru record could not be read/);
  assert.doesNotMatch(shown, /0 of 0|0 built/);
});

test('only the newest run supplies the lead box and its escaped tooltip', () => {
  const shown = leadsPage(
    [
      {
        ...lead,
        run: 3,
        runs: 20,
        model: '<sample>',
        planned: ['sample/app#1'],
        needs_person: [{ item: 'sample/app#3', question: 'Ready & checked?' }],
      },
      { ...lead, step: 'stopped', taken: '2026-12-26T19:00:00Z', reason: 'old reason' },
    ],
    [
      { table: 'track', track: 'plans#9', title: 'First <plan>' },
      { table: 'item', item: 'task#1', track: 'plans#9', state: 'waiting' },
    ],
  );
  assert.match(shown, /<b>1<\/b><span>Gen&#39;s leads running/);
  assert.match(
    shown,
    /title="run 3 of 20, model &#60;sample&#62;.*11:55 AM PT.*sample\/app#3.*Ready &#38; checked\?">First &#60;plan&#62;<small>[^<]* · needs you/,
  );
  assert.doesNotMatch(shown, /old reason|Planned|app#1|open issues/);
});

test('a lead says its state in plain words, ended leads and trials off the plan go, and a queued lead counts as running', () => {
  const review = { ...lead, step: 'review', runs: 20, needs_person: [] };
  const shown = leadsPage([
    { ...review, track: 'sample/a#1', run: 20 },
    { ...review, track: 'sample/b#1', run: 5 },
    { ...review, track: 'sample/c#1', step: 'stopped', reason: 'out of time' },
    { ...lead, step: 'waiting', model: null },
    { ...review, track: 'sample/d#1', run: null },
    { ...lead, track: 'sample/trial#1' },
    { ...review, track: 'sample/e#1', run: 20, needs_person: [{ item: 'sample/app#4', question: 'Ready?' }] },
  ]);
  assert.match(shown, /<b>1<\/b><span>Gen&#39;s leads running/);
  assert.match(shown, /run not known, model not known.*Waits for Brian: not known">plans#9<small>[^<]* · waiting/);
  assert.match(shown, /run 5 of 20[^>]*>b#1<small>[^<]* · waiting for its next run/);
  assert.match(shown, /out of time[^>]*>c#1<small>[^<]* · stopped, needs you/);
  assert.match(shown, /d#1<small>[^<]* · run done, next not known/);
  assert.doesNotMatch(shown, /run 20 of 20|>e#1<|trial#1/);
  assert.equal(shown.match(/Waits for Brian/g)?.length, 1);
});

test('a missing or stale lead record cannot show zero or hide the board, or remove track boxes', () => {
  const ledger = { generated_utc: at, rows: [{ table: 'item', item: 'app#1', title: 'Board item', state: 'waiting' }] };
  for (const gen of [{}, { generated_utc: '2026-12-26T18:59:00Z', rows: [lead] }]) {
    const shown = page({ gen, ledger, shipru: {} }, now);
    assert.match(shown, /<b>not known<\/b><span>Gen&#39;s leads running/);
    assert.match(
      shown,
      /Gen&#39;s leads are not known\. The Gen lead record (could not be read|is out of date).*First reviews are not known.*<h2>Board.*Board item/,
    );
  }
});

test('an unreadable run cannot leave an earlier running lead counted as current', () => {
  for (const bad of [
    {},
    {
      ...lead,
      taken: '2026-12-26T19:57:00Z',
      step: 'invalid',
      needs_person: [{ item: 'sample/app#5', question: 'Ok?' }],
    },
    { ...lead, taken: 'invalid' },
    { ...lead, taken: '2026-12-27T00:00:00Z' },
    { ...lead, taken: '2026-12-26T19:57:00Z', step: 'invalid' },
  ]) {
    const shown = leadsPage([lead, bad]);
    assert.match(shown, /<b>not known<\/b><span>Gen&#39;s leads running/);
    assert.match(shown, /Gen&#39;s leads are not known/);
    assert.doesNotMatch(shown, /invalid/);
  }
});

test('a run cannot supply its own internal Work link', () => {
  const row = { ...lead, fire: 'run', step: 'review', pull: 'work?rejected' };
  const shown = page({ gen: { generated_utc: at, rows: [row] }, ledger: {}, shipru: {} }, now);
  assert.doesNotMatch(shown, /rejected/);
});

const sprint = (numbers: number[]) => ({
  ledger: {
    generated_utc: at,
    rows: [41, 3, 40, 12, 9, 7, 20, 21, 22, 23].flatMap((n) => [
      { table: 'track', track: `plans#${n}`, title: `Track ${n}`, rank: n, focus: [3, 9, 12, 40, 41].includes(n) },
      { table: 'item', track: `plans#${n}`, item: `app#${n}`, state: 'in progress', order: n },
    ]),
  },
  gen: {
    generated_utc: at,
    rows: numbers.map((n) => ({ ...lead, track: `sample/plans#${n}`, fire: `run-${n}` })),
  },
  shipru: { generated_utc: at, rows: [] },
});

test('focus tracks take colours first and a colourless track can still filter', () => {
  const ordered = [3, 9, 12, 40, 41, 7, 20, 21, 22];
  const query = new URLSearchParams({ leads: ordered.map((n) => `plans-${n}`).join(',') });
  const shown = page(sprint(ordered.toReversed()), now, undefined, query);
  assert.equal(page(sprint(ordered), now, undefined, query), shown);
  const boxes = [...shown.matchAll(/<a class="lead tinted" style="([^"]+)"[^>]*>Track (\d+)/g)];
  assert.deepEqual(
    boxes.map((box) => Number(box[2])),
    ordered.slice(0, 8),
  );
  const colours = boxes.map((box) => box[1]).join('');
  assert.equal(new Set(colours.match(/#[a-f0-9]{6}/g)).size, 16);
  assert.doesNotMatch(colours, /#fde9c8|#fdd8d8|#dc2626/);
  assert.match(shown, /Track 22<small>[^<]*working · no color/);
  assert.match(shown, /<div class="card"><a [^>]*>app#22<\/a>/);
  const only = page(sprint([]), now, undefined, new URLSearchParams('leads=plans-22&only=1'));
  assert.match(only, /app#22/);
  assert.doesNotMatch(only, /app#3|card tinted/);
});

test('toggling one box preserves the other tints and clearing the last selection shows everything', () => {
  const found = sprint([41, 3, 12, 9, 40]);
  const render = (query: string) => page(found, now, undefined, new URLSearchParams(query));
  const initial = render('');
  assert.doesNotMatch(initial, /card tinted/);
  assert.match(initial, /aria-checked="false" href="\?leads=plans-9"[^>]*>Track 9/);
  assert.match(text(initial), /Track 9 0 to do · 1 in progress · 0 in review · working/);
  assert.match(text(initial), /app#9 Track 9 · Direct/);
  const one = render('leads=plans-9');
  assert.match(one, /href="\?leads=plans-9&#38;only=1">Show only selected/);
  assert.match(one, /aria-checked="true" href="\?"[^>]*>Track 9/);
  assert.match(one, /href="\?leads=plans-9%2Cplans-40"[^>]*>Track 40/);
  assert.equal(one.match(/card tinted/g)?.length, 1);
  const both = render('leads=plans-9,plans-40');
  assert.match(both, /href="\?leads=plans-40"[^>]*>Track 9/);
  assert.equal(both.match(/card tinted/g)?.length, 2);
  for (const n of [9, 40]) {
    const style = new RegExp(`<a class="lead tinted" style="([^"]+)"[^>]*>Track ${n}<`).exec(both)?.[1];
    assert.ok(both.includes(`class="card tinted" style="${style}"><a href="work?item=app%23${n}"`));
  }
  const board = render('leads=plans-9&only=1').split('<h2>Board')[1] ?? '';
  assert.match(board, /app#9/);
  assert.doesNotMatch(board, /app#12|run-12|app#3/);
  assert.match(render('leads=&only=1'), /app#3.*app#9/);
});

test('a lead tint cannot cover the amber time warning', () => {
  const samples = Array.from({ length: MIN_SAMPLES }, (_, i) => ({
    table: 'issue',
    item: `old#${i}`,
    stage: 'landed',
    ended: at,
    writing_minutes: 8,
    checking_minutes: 2,
  }));
  const late = { table: 'issue', item: 'app#9', stage: 'drafting', stage_minutes: 10 };
  const found = { ...sprint([9]), shipru: { generated_utc: at, rows: [...samples, late] } };
  assert.match(
    page(found, now, undefined, new URLSearchParams('leads=plans-9')),
    /background:#fde9c8;--day:[^>]*><a [^>]*>app#9<\/a>/,
  );
  assert.match(page(found, now, undefined, new URLSearchParams('leads=')), /background:#fde9c8"><a [^>]*>app#9<\/a>/);
});

test('a broken lead filter leaves all track counts and cards visible without echoing rejected values', () => {
  const found = sprint([9]);
  const unfiltered = page(found, now);
  for (const search of [
    'only=rejected',
    'leads=plans-9,rejected&only=1',
    'leads=plans-9&leads=rejected',
    'only=1&only=rejected',
  ]) {
    const query = new URLSearchParams(search);
    const shown = page(found, now, undefined, query);
    assert.match(shown, /Invalid lead selection/);
    assert.equal(query.toString(), '');
    assert.equal(shown.replace('<p class="problem">Invalid lead selection.</p>', ''), unfiltered);
  }
});

test('a missing lead record leaves track selection working without run details', () => {
  const shown = page({ ...sprint([9]), gen: {} }, now, undefined, new URLSearchParams('leads=plans-9&only=1'));
  assert.match(
    shown,
    /Track 9<small>0 to do · 1 in progress · 0 in review<\/small>.*Gen&#39;s leads are not known.*app#9/,
  );
  assert.doesNotMatch(shown, /app#3|title="run/);
});

test('an unreadable ledger puts all runner cards in one unknown box even with an old selection', () => {
  const rows = ['sample/plans#9', 'plans#3', ''].map((track, i) => ({
    table: 'issue',
    item: `task#${i}`,
    track,
    stage: 'drafting',
  }));
  const shown = page(
    { ...sprint([9]), ledger: {}, shipru: { generated_utc: at, rows } },
    now,
    undefined,
    new URLSearchParams('leads=plans-9&only=1'),
  );
  assert.equal(shown.match(/class="lead /g)?.length, 1);
  assert.match(
    text(shown),
    /issue ledger's plan could not be read.*Tracks not known 0 to do · 3 in progress.*task#0 Tracks not known.*task#1.*task#2/s,
  );
});

test('a lasting track stands among those of the sprint, or one that only lacks a milestone with the lasting', () => {
  const week = { milestone: 'Week', due: '2028-01-03' };
  const tracks = {
    A: { focus: true, rank: 9, ...week },
    B: { rank: 2, milestone: 'Lasting', due: null, focus: true },
    C: { rank: 7, ...week },
    D: { rank: 3 },
    E: { rank: 1, milestone: 'Lasting', due: 'week 3' },
    F: { rank: 8, milestone: ' ', due: null },
    G: { rank: 1, ...week, due: '2028-01-03T08:00:00Z' },
  };
  const rows = Object.entries(tracks).flatMap(([title, more], i) => [
    { table: 'track', track: `plans#${i}`, title, ...more },
    { table: 'item', item: `todo#${i}`, track: `plans#${i}`, state: 'waiting', title: `${title}'s` },
  ]);
  const other = { table: 'item', item: 'todo#99', track: '', state: 'waiting', title: "Other's" };
  const ledger = { generated_utc: at, rows: [other, ...rows] };
  const shown = page({ ledger, gen: {}, shipru: {} }, now, undefined, new URLSearchParams());
  const lines = [...shown.matchAll(/<p class="leads">(.*?)<\/p>/gs)].map(([, line = '']) =>
    [...line.matchAll(/<small>(Lasting[^<]*)|>([^<]+)<small>/g)].map(([, label, box]) => label ?? box),
  );
  assert.deepEqual(lines, [
    ['A', 'G', 'D', 'C', 'F'],
    ['Lasting tracks, no end date', 'E', 'B'],
    ['Other fixes and improvements'],
  ]);
  const board = shown.split('<h2>Board')[1] ?? '';
  assert.deepEqual(
    [...board.matchAll(/>(\w+)&#39;s</g)].map(([, title]) => title),
    ['A', 'G', 'D', 'C', 'F', 'E', 'B', 'Other'],
  );
  const colours = [...shown.matchAll(/class="lead tinted" style="([^"]+)"/g)].map(([, colour]) => colour);
  assert.equal(new Set(colours).size, 8);
});

test('one board keeps focus order, counts every open card and limits To do per track', () => {
  const tracks = ['A', 'B', 'C'].map((title, i) => ({
    table: 'track',
    track: `plans#${i + 1}`,
    title,
    focus: i < 2,
    rank: [2, 1, 3][i],
  }));
  const items = [1, 1, 1, 1, 2, 2, 3, 0].map((n, i) => ({
    table: 'item',
    item: `todo#${i}`,
    track: n ? `plans#${n}` : '',
    state: 'waiting',
    order: i,
  }));
  const found = {
    ledger: { generated_utc: at, rows: [...tracks, ...items] },
    gen: { generated_utc: at, rows: [{ ...lead, track: 'sample/plans#2', step: 'review', run: 1, runs: 2 }] },
    shipru: {
      generated_utc: at,
      rows: [
        { table: 'issue', item: 'run#1', track: 'sample/plans#2', stage: 'reviewing' },
        { table: 'issue', item: 'run#2', track: 'plans#1', stage: 'drafting' },
      ],
    },
  };
  const shown = page(found, now, undefined, new URLSearchParams('leads=plans-2'));
  assert.deepEqual(
    [...shown.matchAll(/class="lead [^>]*>([^<]*)/g)].map((m) => m[1]),
    ['B', 'A', 'C', 'Other fixes and improvements'],
  );
  assert.match(text(shown), /B 2 to do · 0 in progress · 1 in review · waiting for its next run/);
  assert.doesNotMatch(shown, /Track:|todo#3/);
  assert.match(
    text(shown),
    /8 todo#4 B .*todo#5 B .*todo#0 A .*todo#2 A .*todo#6 C .*todo#7 Other fixes and improvements .*and 1 more/,
  );
  assert.equal(shown.match(/card tinted/g)?.length, 3);
  for (const board of [shown.split('<h2>Board')[1] ?? '', slice(found, 'Shipru', now)]) {
    assert.equal(board.match(/<tr>/g)?.length, 2);
    assert.equal(board.match(/<td>/g)?.length, 6);
    assert.match(text(board), /run#2 A · Shipru .*run#1 B · Shipru/);
  }
  const only = text(page(found, now, undefined, new URLSearchParams('leads=plans-2&only=1')));
  assert.match(only, /todo#4 B .*todo#5 B .*run#1 B/);
  assert.doesNotMatch(only, /todo#[01267]|run#2/);
});

test('closed issues do not inflate To do and only the newest ten proof waits start expanded', () => {
  const item = { table: 'item', state: 'waiting', track: null, waits_for: 'proof' };
  const rows = [
    { ...item, item: 'app#1', waits_for: 'a new owner' },
    ...Array.from({ length: 11 }, (_, i) => ({
      ...item,
      item: `app#${16 + i}`,
      moved_at: `2026-12-${16 + i}`,
      waits_for: i ? 'proof' : 'proof: missing link',
      blocked_by: i ? [] : [{ item: 'app#2', open: true }],
    })),
  ];
  const shown = page({ ledger: { generated_utc: at, rows }, shipru: {}, gen: {} }, now);
  const plain = text(shown);
  assert.match(plain, /In review \| Closed, waiting for proof \| Landed/);
  assert.match(plain, /\| 1 app#1 .*a new owner \| {2}\| {2}\| 11 app#26 .*closed 2026-12-26, no proof yet/);
  assert.match(plain, /Proof: <link> comment/);
  assert.match(shown, /app#17.*<details><summary>1 more<\/summary>.*app#16.*<\/details>/);
  assert.doesNotMatch(shown, /blocked: waits for proof/);
});

test('a same-day runner cannot hide a date-only proof wait, but a later move reopens work', () => {
  const shipru = { generated_utc: at, rows: [{ table: 'issue', item: 'app#1', stage: 'reviewing', stage_minutes: 5 }] };
  const item = { table: 'item', item: 'app#1', state: 'waiting', waits_for: 'proof' };
  const show = (moved_at: string) => {
    const ledger = { generated_utc: at, rows: [{ ...item, moved_at }] };
    return gather({ ledger, shipru, gen: {} }, now).work.map((one) => one.step);
  };
  assert.deepEqual(show('2026-12-26'), ['proof']);
  assert.deepEqual(show('2026-12-25'), ['review']);
  assert.deepEqual(show('2026-12-26T19:49:00Z'), ['review']);
  assert.deepEqual(show('2026-12-26T19:51:00Z'), ['proof']);
});

test('a missing or impossible closure date cannot put a guessed date on a proof card', () => {
  const item = { table: 'item', item: 'app#1', state: 'waiting', waits_for: 'proof' };
  for (const moved_at of [undefined, '2026-02-30']) {
    const ledger = { generated_utc: at, rows: [{ ...item, moved_at }] };
    assert.match(page({ ledger, shipru: {}, gen: {} }, now), /closed date not known, no proof yet/);
  }
});

test('each source shows its own age without borrowing a missing or stale timestamp', () => {
  const record = (minutes: number) => ({
    generated_utc: new Date(now.getTime() - minutes * 60_000).toISOString(),
    rows: [],
  });
  const found = { ledger: record(14), shipru: record(2), gen: record(3) };
  assert.match(
    text(page(found, now)),
    /Issue ledger written 14 minutes ago; Shipru 2 minutes ago; Gen's leads 3 minutes ago/,
  );
  assert.match(
    text(page({ ...found, shipru: record(61), gen: { rows: [], ran_at: at } }, now)),
    /Shipru not known; Gen's leads not known/,
  );
});

const stopped = { table: 'issue', stage: 'stopped', ended: at };

test('settled stops count once without hiding open stops or guessing a missing issue state', () => {
  const ledger = {
    generated_utc: at,
    rows: [1, 2, 3].map((n) => ({ table: 'item', item: `app#${n}`, state: 'dropped', moved_at: at })),
  };
  const rows = [
    { ...stopped, item: 'app#4', issue_state: 'not_planned' },
    { ...stopped, item: 'app#5', issue_state: 'not_planned' },
    { ...stopped, item: 'app#6', issue_state: 'completed' },
    { ...stopped, item: 'app#7', issue_state: 'open', why: 'turned_down' },
    { ...stopped, item: 'app#8', issue_state: 'open', why: 'no_agent' },
    { ...stopped, item: 'app#9' },
    { ...stopped, item: 'app#7', issue_state: 'completed', ended: '2026-12-25T20:00:00Z' },
    { ...stopped, item: 'old#1', issue_state: 'open', ended: '2026-12-18T20:00:00Z' },
  ];
  const found = { ledger, shipru: { generated_utc: at, rows }, gen: { generated_utc: at, rows: [] } };
  const shown = page(found, now);
  assert.ok(
    shown.includes(
      'Stopped, last 7 days: 5 closed as not needed, 1 done another way, 2 still open (below), 1 not known.',
    ),
  );
  assert.match(
    shown,
    /<td><b>3<\/b>.*app#7.*turned down by review.*app#8.*no writer free.*app#9.*no reason recorded · state not known/,
  );
  assert.doesNotMatch(shown, /app#[1-6]|old#1/);
  assert.match(slice(found, 'Shipru', now), /2 closed as not needed, 1 done another way/);
  assert.match(slice(found, 'Direct', now), /3 closed as not needed.*No work on the board/);
});

test('only an unready stop with a pull moves to In review and the runner totals stay unchanged', () => {
  const rows = [
    { ...stopped, item: 'app#1', why: 'unready', pull: 'https://github.com/example/app/pull/2' },
    { ...stopped, item: 'app#2', why: 'unready', issue_state: 'invalid' },
    { ...stopped, item: 'app#3', why: '<other>', issue_state: 'open' },
  ];
  const found = { ledger: {}, shipru: { generated_utc: at, rows }, gen: {} };
  const board = slice(found, 'Shipru', now);
  assert.match(board, /1 still open \(below\), 1 not known/);
  assert.match(
    board,
    /<td><\/td><td><\/td><td><b>1<\/b>.*app#1.*<td><b>2<\/b>.*app#2.*not ready · state not known.*&#60;other&#62;/,
  );
  assert.match(page(found, now), /<b>0<\/b><span>In progress or in review/);
});

test("a thread's pull request that Shipru let go never stands on the board as a stopped or reviewed issue", () => {
  const pull = (n: number) => `https://github.com/example/app/pull/${n}`;
  const rows = [
    { ...stopped, item: 'example/app#1', why: 'turned_down', issue_state: 'open', pull: pull(1) },
    { ...stopped, item: 'example/app#2', why: 'unready', pull: pull(2) },
    { ...stopped, item: 'example/app#3', why: 'turned_down', issue_state: 'open', pull: pull(4) },
    { table: 'issue', item: 'example/app#5', stage: 'reviewing', taken: at, pull: pull(5) },
  ];
  const shown = page({ ledger: {}, shipru: { generated_utc: at, rows }, gen: {} }, now);
  assert.match(shown, /1 still open \(below\), 0 not known/);
  assert.match(shown, /app#5.*app#3/);
  assert.doesNotMatch(shown, /app#[12]/);
});

test('an earlier Shipru stop cannot hide a later direct try or a dropped issue', () => {
  const ledger = {
    generated_utc: at,
    rows: ['in progress', 'dropped'].map((state, n) => ({
      table: 'item',
      item: `app#${n + 1}`,
      state,
      moved_at: at,
    })),
  };
  const rows = ledger.rows.map(({ item }) => ({ ...stopped, item, ended: '2026-12-25T20:00:00Z' }));
  const shown = page({ ledger, shipru: { generated_utc: at, rows }, gen: {} }, now);
  assert.match(shown, /1 closed as not needed, 0 done another way, 0 still open \(below\), 0 not known/);
  assert.match(shown, /app#1<\/a><small>Other fixes and improvements · Direct/);
  assert.match(shown, /<b>0<\/b><span>In progress or in review/);
  assert.doesNotMatch(shown, /app#2/);
});

test('work in a state that the page does not know leaves the board without a word, or stands under To do', () => {
  const item = (number: number, more: object) => ({
    table: 'item',
    item: `a#${number}`,
    title: `plan ${number}`,
    ...more,
  });
  const run = (number: number, stage: unknown, more: object = {}) => ({
    table: 'issue',
    item: `o/a#${number}:o/a`,
    stage,
    taken: at,
    ...more,
  });
  const earlier = { taken: '2026-12-26T18:00:00Z', ended: '2026-12-26T18:30:00Z' };
  const show = (items: object[], runs: object[]) => {
    const found = {
      ledger: { generated_utc: at, rows: items },
      shipru: { generated_utc: at, rows: runs },
      gen: { generated_utc: at, rows: [] },
    };
    const html = page(found, now);
    // The page of one holder says the same.
    for (const line of html.match(/The [^.]*a state this page[^.]*\./g) ?? [])
      assert.ok(slice(found, 'Direct', now).includes(line), line);
    return text(html);
  };
  const ledgerSays = (what: string) => `The issue ledger has ${what}, so the board leaves`;
  const shipruSays = (what: string) => `The Shipru record has ${what}, so the board leaves`;

  const both = show([item(1, { state: 'not started' }), item(2, { state: 'paused' })], [run(1, 'rebasing')]);
  assert.ok(both.includes(shipruSays("1 issue in a state this page doesn't know (rebasing)")), both);
  assert.ok(both.includes(ledgerSays("1 issue in a state this page doesn't know (paused)")), both);
  assert.doesNotMatch(both, /plan 1|plan 2/);

  // Two tries of one issue, a stage that every object has, one that is missing, and markup.
  const many = show(
    [],
    [
      run(1, 'rebasing'),
      run(1, 'rebasing', earlier),
      run(2, 'constructor'),
      run(3, null),
      run(4, `<b>${'z'.repeat(50)}`),
    ],
  );
  assert.ok(
    many.includes(
      shipruSays("4 issues in a state this page doesn't know (rebasing, constructor, no state and others)"),
    ),
    many,
  );
  const markup = page(
    { ledger: {}, shipru: { generated_utc: at, rows: [run(4, `<b>${'z'.repeat(50)}`)] }, gen: {} },
    now,
  );
  assert.ok(markup.includes(`(&#60;b&#62;${'z'.repeat(37)})`), markup);

  // The newest try decides, in either order.
  const old = run(1, 'rebasing', earlier);
  assert.match(show([], [old, run(1, 'drafting')]), /a#1 Other/);
  assert.doesNotMatch(show([], [old, run(1, 'drafting')]), /this page doesn't know/);
  const landed = run(1, 'landed', earlier);
  assert.doesNotMatch(show([], [run(1, 'rebasing'), landed]), /a#1/);

  // An open try without a time of its own began `stage_minutes` before the record was written.
  const open = run(1, 'rebasing', { taken: undefined, stage_minutes: 5 });
  const timed = show([], [landed, open]);
  assert.ok(timed.includes(shipruSays("1 issue in a state this page doesn't know (rebasing)")), timed);
  // Only the newest of several unknown tries is named, so the older ones can't crowd another issue's state out.
  const older = ['one', 'two', 'three'].map((stage) => run(1, stage, earlier));
  for (const tries of [
    [...older, run(1, 'rebasing')],
    [run(1, 'rebasing'), ...older],
  ]) {
    const shown = show([], tries);
    assert.ok(shown.includes(shipruSays("1 issue in a state this page doesn't know (rebasing)")), shown);
  }

  // Rows that name no issue are not each other's.
  const none = show(
    [
      { table: 'item', state: 'waiting' },
      { table: 'item', title: 'plan without an issue', state: 'not started' },
    ],
    [run(1, 'rebasing', { item: '' }), run(1, 'rebasing', { item: '' })],
  );
  assert.ok(none.includes(shipruSays("2 issues in a state this page doesn't know (rebasing)")), none);
  assert.ok(none.includes(ledgerSays("1 issue in a state this page doesn't know (no title or item)")), none);
  assert.match(none, /plan without an issue/);

  // An open blocker must not turn an unknown state into To do.
  const blocked = show([item(1, { state: 'paused', blocked_by: [{ item: 'b#8', open: true }] })], []);
  assert.ok(blocked.includes(ledgerSays("1 issue in a state this page doesn't know (paused)")), blocked);
  assert.doesNotMatch(blocked, /plan 1/);
  const nameless = show(
    [
      { table: 'item', state: 'waiting' },
      { table: 'item', state: 'waiting' },
    ],
    [],
  );
  assert.ok(nameless.includes(ledgerSays("2 issues in a state this page doesn't know (no title or item)")), nameless);

  // Left out on purpose, or shown by the runner that holds it: nothing to say.
  const pull = { item: 'o/a#7', pull: 'https://github.com/o/a/pull/7' };
  const meant = show(
    [item(3, { state: 'paused' })],
    [run(1, 'withdrawn'), run(7, 'stopped', pull), run(3, 'drafting')],
  );
  assert.doesNotMatch(meant, /this page doesn't know/);
  assert.match(meant, /plan 3/);
});
