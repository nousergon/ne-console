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

test('closed issues do not inflate To do and only the newest ten proof waits start expanded', () => {
  const item = { table: 'item', state: 'waiting', track: null, waits_for: 'proof' };
  const rows = [
    { ...item, item: 'app#1', waits_for: 'a new owner' },
    ...Array.from({ length: 11 }, (_, i) => ({
      ...item,
      item: `app#${16 + i}`,
      moved_at: `2026-12-${16 + i}`,
      waits_for: i ? 'proof' : 'proof: missing link',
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
