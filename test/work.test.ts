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
const leadsPage = (rows: object[], items: object[] = []) =>
  page({ gen: { generated_utc: at, rows }, ledger: { generated_utc: at, rows: items }, shipru: {} }, now).split(
    '<h2>Board',
  )[0] ?? '';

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
    [{ table: 'track', track: 'plans#9', title: 'First <plan>' }],
  );
  assert.match(shown, /<b>1<\/b><span>Gen&#39;s leads running/);
  assert.match(
    shown,
    /title="run 3 of 20, model &#60;sample&#62;.*11:55 AM PT.*sample\/app#3.*Ready &#38; checked\?">First &#60;plan&#62;<small>running/,
  );
  assert.doesNotMatch(shown, /old reason|Planned|app#1|open issues/);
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
  assert.match(shown, /run not known, model not known.*Waits for Brian: not known">plans#9<small>running/);
  assert.match(shown, /run 5 of 20[^>]*>b#1<small>waiting/);
  assert.match(shown, /run 20 of 20[^>]*>a#1<small>used its runs/);
  assert.match(shown, /out of time[^>]*>c#1<small>stopped/);
  assert.match(shown, /d#1<small>ended, not known whether more runs follow/);
  assert.equal(shown.match(/Waits for Brian/g)?.length, 1);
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
  assert.match(shown, /run not known.*plans#9<small>running/);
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

test('box order and eight distinct colours depend only on the lead track numbers', () => {
  const ordered = [3, 7, 9, 12, 20, 21, 22, 40, 41];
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
  assert.match(shown, /Track 41<small>running · no color/);
  assert.match(shown, /<div class="card"><a [^>]*>app#41<\/a>/);
});

test('toggling one box preserves the other tints and never colours a runner by its track alone', () => {
  const found = sprint([41, 3, 12, 9, 40]);
  const render = (query: string) => page(found, now, undefined, new URLSearchParams(query));
  const initial = render('');
  assert.doesNotMatch(initial, /card tinted/);
  assert.match(initial, /aria-checked="false" href="\?leads=plans-9"[^>]*>Track 9/);
  assert.match(text(initial), /Track 9 running/);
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
  assert.match(board, /run-9/);
  assert.doesNotMatch(board, /app#12|run-12|app#3/);
  assert.match(render('leads=&only=1'), /No work on the board/);
});

test('a Gen card follows the ledger issue key even when its run names a different track', () => {
  const found = sprint([9, 12]);
  const rows = found.gen.rows.map((row) => ({
    ...row,
    item: row.track.endsWith('#9') ? 'sample/app#12' : 'sample/app#99',
  }));
  const shown = page({ ...found, gen: { ...found.gen, rows } }, now, 'Gen', new URLSearchParams('leads=plans-12'));
  assert.match(shown, /class="card tinted" [^>]*><a [^>]*>app#12<\/a>/);
  assert.match(shown, /class="card"><a [^>]*>app#99<\/a>/);
  assert.match(text(shown), /app#12 Track 12 · Gen/);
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

test('Show only selected cannot show unrelated work when the lead record is unavailable', () => {
  const shown = page({ ...sprint([9]), gen: {} }, now, undefined, new URLSearchParams('only=1'));
  assert.match(shown, /Selected work is not known/);
  assert.doesNotMatch(shown, /app#3|No work on the board|All \(0\)/);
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
  assert.match(
    plain,
    /Not in a track \| 1 app#1 .*a new owner \| {2}\| {2}\| 11 app#26 .*closed 2026-12-26, no proof yet/,
  );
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
