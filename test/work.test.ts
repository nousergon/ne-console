import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { text } from '../src/text.ts';
import { GEN_LEADS, gather, LEDGER_ROWS, limits, MIN_SAMPLES, page } from '../src/work.ts';

const now = new Date('2026-12-26T20:00:00Z');
const at = '2026-12-26T19:55:00Z';

test('a Gen run whose issue the ledger has closed shows as landed, since Gen never writes landed', () => {
  const { work } = gather(
    {
      gen: {
        generated_utc: at,
        rows: [
          { table: 'lead_run', fire: 'f1', item: 'nousergon/krepis#7', step: 'review', since: '2026-12-26T18:00:00Z' },
        ],
      },
      ledger: {
        generated_utc: at,
        rows: [{ table: 'item', item: 'krepis#7', state: 'done', moved_at: '2026-12-26T19:00:00Z', track: 't' }],
      },
      shipru: {},
    },
    now,
  );
  assert.deepEqual(
    work.map((one) => [one.who, one.key, one.step]),
    [['Gen', 'krepis#7', 'landed']],
  );
});

test('time colours stay off until a step has enough measured times, so a guess never turns a card red', () => {
  const few = Array.from({ length: MIN_SAMPLES - 1 }, () => 10);
  assert.deepEqual(limits({ working: few, review: [] }), {});
  assert.deepEqual(limits({ working: [...few, 10], review: [] }).working, { amber: 10, red: 20, n: MIN_SAMPLES });
});

test("runners' work outside every track comes first, so the board never looks as if only plan items are worked on", () => {
  const html = page(
    {
      ledger: {
        generated_utc: at,
        rows: [
          { table: 'track', track: 'plans#2', title: 'Second', rank: 2 },
          { table: 'track', track: 'plans#1', title: 'First', rank: 1 },
          { table: 'item', item: 'a#1', state: 'in progress', moved_at: at, track: 'plans#2' },
          { table: 'item', item: 'a#2', state: 'in progress', moved_at: at, track: 'plans#1' },
          { table: 'item', item: 'tracker#6', state: 'done', moved_at: at, track: '' },
        ],
      },
      shipru: {
        generated_utc: at,
        rows: [
          { table: 'issue', item: 'o/tracker#5:o/b', stage: 'drafting', taken: at },
          // Closed by the ledger after Shipru last moved it, outside every track: still in the same first row.
          {
            table: 'issue',
            item: 'o/tracker#6:o/b',
            stage: 'drafting',
            taken: '2026-12-26T18:00:00Z',
            stage_minutes: 100,
          },
        ],
      },
      gen: {
        generated_utc: at,
        rows: [{ table: 'lead_run', fire: 'f1', step: 'working', since: at }],
      },
    },
    now,
  );
  const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td>/g)].map((found) => found[1]);
  assert.deepEqual(rows, ['Not in a track', 'First', 'Second']);
  const first = html.slice(html.indexOf('Not in a track'), html.indexOf('<td>First'));
  assert.match(first, /Shipru/);
  assert.match(first, /Gen/);
});

test('track counts include untracked cards and Gen-only tracks, and filters never show unrelated cards or echo rejected keys', async () => {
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
      GEN_LEADS,
      {
        generated_utc,
        rows: [
          { table: 'lead_run', fire: 'gen-run', step: 'working', track: 'gen#1' },
          { table: 'lead_run', fire: 'gen-untracked', step: 'working' },
        ],
      },
    ],
  ]);
  const server = serve(() => {}, '/next', {
    sources: {},
    s3: {
      list: async () => [],
      get: async (key) => {
        const record = records.get(key);
        if (!record) throw new Error('NoSuchKey');
        return JSON.stringify(record);
      },
    },
  });
  const get = (query: string): Promise<string> =>
    new Promise((resolve, reject) => {
      let status = 0;
      server.emit(
        'request',
        { url: `/next/p/work?${query}` },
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

  const all = await get('track=');
  assert.match(all, /All \(3\)/);
  assert.match(all, /Not in a track \(1\)/);
  assert.match(all, /href="\?track=plan">Plan track \(1\)/);
  assert.match(all, /href="\?track=gen%231">gen#1 \(1\)/);
  assert.doesNotMatch(all, /Unused track|No such track/);

  const filtered = await get('track=gen%231');
  assert.match(filtered, /gen-run/);
  assert.doesNotMatch(filtered, /a#1|gen-untracked|No such track/);

  const byHolder = await get('who=gen&track=gen%231');
  assert.match(byHolder, /href="\?who=gen"[^>]*>All \(2\)/);
  assert.match(byHolder, /fetch\("\/next\/own\/work\?who=gen&track=gen%231"\)/);
  assert.doesNotMatch(byHolder, /Plan track/);

  const selection = await get('leads=gen-1,plans-9&only=1');
  assert.match(selection, /fetch\("\/next\/own\/work\?leads=gen-1%2Cplans-9&only=1"\)/);

  const unknown = await get('track=gen%231-rejected');
  assert.match(unknown, /No such track/);
  assert.match(unknown, /fetch\("\/next\/own\/work"\)/);
  assert.doesNotMatch(unknown, /rejected/);
  assert.equal(unknown.replace('<p class="problem">No such track</p>', ''), all);
});

test('a board with no record read says its counts are not known, never that nothing is in progress', () => {
  const html = page({ ledger: {}, shipru: {}, gen: {} }, now);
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
const leadsPage = (rows: object[], items: object[] = []) =>
  page({ gen: { generated_utc: at, rows }, ledger: { generated_utc: at, rows: items }, shipru: {} }, now).split(
    '<h2>Board',
  )[0] ?? '';

test('only the newest run counts, with open issues in ledger order even when a runner holds one', () => {
  const item = {
    table: 'item',
    track: 'plans#9',
    state: 'waiting',
    moved_at: '2026-12-24T20:00:00Z',
    waits_for: 'proof',
  };
  const shown = leadsPage(
    [
      {
        ...lead,
        item: 'sample/app#1',
        run: 3,
        runs: 20,
        model: '<sample>',
        planned: ['sample/app#1', 'sample/app#2'],
        needs_person: [{ item: 'sample/app#3', question: 'Ready & checked?' }],
      },
      { ...lead, step: 'stopped', taken: '2026-12-26T19:00:00Z', reason: 'old reason' },
    ],
    [
      { table: 'track', track: item.track, title: 'First <plan>' },
      ...[7, 6, 5, 4, 3, 2, 1].map((order) => ({
        ...item,
        order,
        item: `app#${order}`,
        title: `Task ${order}`,
        url: `https://example.org/${order}`,
      })),
      ...['done', 'dropped'].map((state) => ({ ...item, state, title: 'closed' })),
      { ...item, track: 'plans#8', title: 'elsewhere' },
    ],
  );
  assert.match(shown, /<b>1<\/b><span>Gen&#39;s leads running/);
  assert.match(shown, /href="https:\/\/github.com\/sample\/plans\/issues\/9"[^>]*>First &#60;plan&#62;<\/a>/);
  assert.match(shown, /running, run 3 of 20, model &#60;sample&#62;.*11:55 AM PT.*sample\/app#1.*sample\/app#2/);
  assert.match(shown, /href="https:\/\/example.org\/1"[^>]*>Task 1<\/a> · waiting, 2 days, for proof/);
  assert.deepEqual(shown.match(/Task \d|2 more/g), [
    'Task 1',
    'Task 2',
    'Task 3',
    'Task 4',
    'Task 5',
    '2 more',
    'Task 6',
    'Task 7',
  ]);
  assert.match(shown, /Waits for Brian.*sample\/app#3.*Ready &#38; checked\?/);
  assert.doesNotMatch(shown, /old reason|closed|elsewhere/);
});

test('review waits only with runs left and a queued lead counts as running', () => {
  const review = { ...lead, step: 'review', runs: 20, needs_person: [] };
  const shown = leadsPage([
    { ...review, track: 'sample/a#1', run: 20 },
    { ...review, track: 'sample/b#1', run: 5 },
    { ...review, track: 'sample/c#1', step: 'stopped', reason: 'out of time' },
    { ...lead, step: 'waiting', model: null },
    { ...review, track: 'sample/d#1', run: null },
  ]);
  assert.match(shown, /<b>1<\/b><span>Gen&#39;s leads running/);
  assert.match(shown, /running, run not known, model not known.*Planned: not known.*Waits for Brian.*not known/);
  assert.match(
    shown,
    /waiting, run 5 of 20.*used its runs, run 20 of 20.*stopped \(out of time\).*ended, not known whether more runs follow/,
  );
  assert.equal(shown.match(/Waits for Brian/g)?.length, 1);
});

test('old lead rows still show issues without unsafe links or a guessed age', () => {
  const shown = leadsPage(
    [lead],
    ['https://user@example.org/', 'javascript:bad'].map((url, order) => ({
      table: 'item',
      track: 'plans#9',
      title: 'Check <it>',
      state: 'in progress',
      order,
      url,
    })),
  );
  assert.match(shown, /Check &#60;it&#62; · in progress, time not known/);
  assert.doesNotMatch(shown, /user@|javascript:/);
});

test('a missing or stale lead record cannot show zero or hide the board, and missing issues leave the lead visible', () => {
  const ledger = { generated_utc: at, rows: [{ table: 'item', item: 'app#1', title: 'Board item', state: 'waiting' }] };
  for (const gen of [{}, { generated_utc: '2026-12-26T18:59:00Z', rows: [lead] }]) {
    const shown = page({ gen, ledger, shipru: {} }, now);
    assert.match(shown, /<b>not known<\/b><span>Gen&#39;s leads running/);
    assert.match(
      shown,
      /Gen&#39;s leads are not known\. The Gen lead record (could not be read|is out of date).*<h2>Board.*Board item/,
    );
  }
  const shown = page({ gen: { generated_utc: at, rows: [lead] }, ledger: {}, shipru: {} }, now);
  assert.match(shown, /plans#9.*running, run not known.*issues not known/);
});

test('an unreadable run cannot leave an earlier running lead counted as current', () => {
  for (const bad of [
    {},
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

test('a partial ledger cannot make a lead look out of issues', () => {
  const item = { table: 'item', state: 'waiting', order: 1 };
  for (const row of [{}, { ...item, title: 'Missing track' }, { ...item, track: 'plans#9' }]) {
    const shown = leadsPage([lead], [row]);
    assert.match(shown, /running, run not known.*issues not known/);
    assert.doesNotMatch(shown, /No open issues/);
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
      { table: 'track', track: `plans#${n}`, title: `Track ${n}`, focus: [3, 9, 12, 40, 41].includes(n) },
      { table: 'item', track: `plans#${n}`, item: `app#${n}`, state: 'in progress', order: n },
    ]),
  },
  gen: {
    generated_utc: at,
    rows: numbers.map((n) => ({ ...lead, track: `sample/plans#${n}`, fire: `run-${n}` })),
  },
  shipru: { generated_utc: at, rows: [] },
});

test('a lower numbered outside lead or a missing focus lead cannot move the sprint colours', () => {
  const ordered = [3, 9, 12, 40, 41, 7, 20, 21, 22];
  const shown = page(sprint(ordered.toReversed()), now);
  const colours = ordered.map((n) => {
    const style = new RegExp(
      `<section class="lead tinted" style="([^"]+)"><a [^>]*aria-label="Toggle Track ${n}"`,
    ).exec(shown)?.[1];
    const card = new RegExp(`<div class="card tinted" style="([^"]+)"><a [^>]*>app#${n}</a>`).exec(shown)?.[1];
    assert.equal(card, style);
    return style;
  });
  assert.equal(colours.pop(), undefined);
  assert.match(shown, /<div class="card"><a [^>]*>app#22<\/a><small>Track 22/);
  assert.equal(new Set(colours.join('').match(/#[a-f0-9]{6}/g)).size, 16);
  assert.doesNotMatch(colours.join(''), /#fde9c8|#fdd8d8|#dc2626/);
  assert.equal(page(sprint(ordered), now), shown);
  // Without focus reservations, the same slots go to the leads in numeric order.
  const outside = sprint(ordered);
  for (const row of outside.ledger.rows) if (row.table === 'track') row.focus = false;
  const numeric = page(outside, now);
  ordered
    .toSorted((a, b) => a - b)
    .slice(0, colours.length)
    .forEach((n, i) => {
      assert.ok(numeric.includes(`style="${colours[i]}"><a href="work?item=app%23${n}"`));
    });
  const partial = page(sprint([7, 12]), now);
  assert.ok(partial.includes(`style="${colours[2]}"><a href="work?item=app%2312"`));
  assert.ok(partial.includes(`style="${colours[5]}"><a href="work?item=app%237"`));
});

test('deselecting a lead removes only the tint until Show only selected hides its cards and unled work', () => {
  const found = sprint([9, 12]);
  const render = (query: string) => page(found, now, undefined, new URLSearchParams(query));
  assert.match(render(''), /href="\?leads=plans-9" aria-label="Toggle Track 12"/);
  const one = render('leads=plans-9');
  assert.match(one, /href="\?leads=plans-9&#38;only=1">Show only selected/);
  assert.match(one, /href="\?leads=" aria-label="Toggle Track 9"/);
  assert.match(one, /<div class="card"><a [^>]*>app#12<\/a>/);
  assert.match(one, /<div class="card"><a [^>]*>app#3<\/a>/);
  assert.match(text(one), /app#9 Track 9 · Direct/);
  assert.doesNotMatch(text(one), /Select/);
  const board = render('leads=plans-9&only=1').split('<h2>Board')[1] ?? '';
  assert.match(board, /<div class="card tinted" [^>]*><a [^>]*>app#9<\/a>/);
  assert.match(board, /run-9/);
  assert.doesNotMatch(board, /app#12|run-12|app#3/);
  assert.match(render('leads=&only=1'), /No work on the board/);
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
  assert.match(page(found, now), /background:#fde9c8;--day:[^>]*><a [^>]*>app#9<\/a>/);
  assert.match(page(found, now, undefined, new URLSearchParams('leads=')), /background:#fde9c8"><a [^>]*>app#9<\/a>/);
});

test('a broken lead filter cannot echo rejected values or report an empty selection', () => {
  for (const search of ['leads=plans-9,rejected&only=1', 'leads=plans-9&leads=rejected', 'only=1&only=rejected']) {
    const query = new URLSearchParams(search);
    const shown = page(sprint([9]), now, undefined, query);
    assert.match(shown, /Invalid lead selection/);
    assert.doesNotMatch(shown + query, /rejected|No work on the board/);
  }
});

test('Show only selected cannot show unrelated work when the lead record is unavailable', () => {
  const shown = page({ ...sprint([9]), gen: {} }, now, undefined, new URLSearchParams('only=1'));
  assert.match(shown, /Selected work is not known/);
  assert.doesNotMatch(shown, /app#3|No work on the board|All \(0\)/);
});
