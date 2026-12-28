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
  const html = board({ ledger, shipru: {}, praxis: {}, gen: {} }, now);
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

test('a stale record is left out of the counts and its fields read not known, never none', () => {
  const stale = { generated_utc: '2026-12-27T00:00:00Z', rows: [] };
  const html = page(stale, stale, shipru, 'krepis#7', now);
  assert.match(html, /krepis#7: 1 Shipru run\. Not known in full/);
  assert.doesNotMatch(html, /moves? on the ledger|Nothing on the ledger/);
  assert.match(html, /<td>not known<\/td><td>not known<\/td>/);
  assert.match(html, /Not known: the paths record is not current/);
});
