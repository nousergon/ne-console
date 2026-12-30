import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/path.ts';
import { page as board } from '../src/work.ts';

const now = new Date('2026-12-28T18:00:00Z');
const at = '2026-12-28T17:30:00Z';
const ledger = {
  generated_utc: at,
  rows: [
    {
      table: 'item',
      item: 'krepis#7',
      title: 'Fix it',
      url: 'https://github.com/nousergon/krepis/issues/7',
      track: 'plans#9',
      state: 'in progress',
      moved_at: at,
    },
  ],
};
const shipru = {
  generated_utc: at,
  rows: [
    {
      table: 'issue',
      item: 'nousergon/krepis#7',
      stage: 'reviewing',
      taken: '2026-12-28T10:00:00Z',
      waiting_minutes: 5,
      writing_minutes: 17,
      checking_minutes: 2,
      reviewing_minutes: 40,
      merging_minutes: 0,
      pull: 'https://github.com/nousergon/krepis/pull/8',
    },
    { table: 'issue', item: 'nousergon/krepis#70', stage: 'landed', taken: '2026-12-28T09:00:00Z' },
  ],
};

test("every card opens its item's path on Work from any page under /p/, never only GitHub or the page it sits on", () => {
  const html = board({ ledger, shipru: {}, gen: {} }, now);
  assert.match(html, /<a href="work\?item=krepis%237">Fix it<\/a>/);
});

test("an item's path lists its ledger moves in order and its Shipru runs with each stage's minutes, and no other item's", () => {
  const paths = {
    generated_utc: at,
    rows: [
      {
        table: 'move',
        item: 'krepis#7',
        seq: 2,
        from: 'in progress',
        to: 'waiting',
        waits_for: 'the vendor',
        at: '2026-12-28T12:00:00Z',
      },
      {
        table: 'move',
        item: 'krepis#7',
        seq: 1,
        from: 'pool',
        to: 'in progress',
        owner: 'shipru',
        at: '2026-12-28T10:00:00Z',
      },
      { table: 'move', item: 'krepis#70', seq: 1, from: 'pool', to: 'done', at: '2026-12-28T09:00:00Z' },
    ],
  };
  const html = page(paths, ledger, shipru, 'krepis#7', now);
  assert.match(html, /2 moves on the ledger, 1 Shipru run/);
  assert.ok(html.indexOf('2026-12-28 10:00') < html.indexOf('the vendor'));
  assert.match(html, /<td>reviewing<\/td><td>5<\/td><td>17<\/td><td>2<\/td><td>40<\/td><td>0<\/td>/);
  assert.match(html, /krepis\/pull\/8/);
});

test('the issue Now cell shows the open review in UTC and only links to GitHub', () => {
  const paths = { generated_utc: at, rows: [] };
  const show = (fields: Record<string, unknown>) =>
    page(paths, { ...ledger, rows: [{ ...ledger.rows[0], title: '<Fix it>', ...fields }] }, shipru, 'krepis#7', now);
  const review_since = '2026-12-28T09:31:52-08:00';
  const shown = show({ review_since, review_url: 'https://github.com/example/repo/pull/9' });
  assert.match(shown, /krepis#7 &#60;Fix it&#62;<\/a>/);
  assert.match(
    shown,
    /<td><a href="https:\/\/github\.com\/example\/repo\/pull\/9"[^>]*>in progress, in review since 2026-12-28 17:31<\/a><\/td>/,
  );
  assert.match(
    show({ review_since, review_url: 'https://user:password@github.com/example/repo/pull/9' }),
    /<td>in progress, in review since 2026-12-28 17:31<\/td>/,
  );
  for (const [review_url, escaped] of [
    ['https://github.com.example/pull/9', 'https://github.com.example/pull/9'],
    ['https://github.com@example.org/pull/9', 'https://github.com@example.org/pull/9'],
    ['https://github.com/example/repo/pull/9?<b>', 'https://github.com/example/repo/pull/9?&#60;b&#62;'],
    ['<b>untrusted</b>', '&#60;b&#62;untrusted&#60;/b&#62;'],
  ]) {
    assert.ok(
      show({ review_since, review_url }).includes(
        `<td>in progress, in review since 2026-12-28 17:31 (${escaped})</td>`,
      ),
    );
  }
  assert.match(show({ review_since }), /<td>in progress, review status not known<\/td>/);
  assert.match(
    show({ review_since: '2026-02-30T09:31:52Z', review_url: 'https://github.com/example/repo/pull/9' }),
    /<td>in progress, review status not known<\/td>/,
  );
  assert.match(show({}), /<td>in progress<\/td>/);
  assert.equal(show({ review_since: null, review_url: null }), show({}));
});

test('a stale record is left out of the counts and its fields read not known, never none', () => {
  const stale = { generated_utc: '2026-12-27T00:00:00Z', rows: [] };
  const html = page(stale, stale, shipru, 'krepis#7', now);
  assert.match(html, /krepis#7: 1 Shipru run\. Not known in full/);
  assert.doesNotMatch(html, /moves? on the ledger|Nothing on the ledger/);
  assert.match(html, /<td>not known<\/td><td>not known<\/td>/);
  assert.match(html, /Not known: the paths record is not current/);
});

test('a Shipru branch search or lookalike URL cannot stand in for a pull request on either page', () => {
  const url = 'https://github.com/acme/app/pull/12';
  const show = (pull: string) => {
    const runs = { ...shipru, rows: [{ ...shipru.rows[0], pull }] };
    return [page({}, ledger, runs, 'krepis#7', now), board({ ledger, shipru: runs, gen: {} }, now)];
  };
  assert.ok(show(url)[0]?.includes(`href="${url}"`));
  for (const pull of [
    'https://github.com/acme/app/pulls?q=head:x',
    url.replace('github.com', 'example.org'),
    `${url}/files`,
    `${url}?q=x`,
  ]) {
    for (const shown of show(pull)) {
      assert.match(shown, /no pull request yet/);
      assert.ok(!shown.includes(pull));
    }
  }
});
