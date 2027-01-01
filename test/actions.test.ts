import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asks, waiting } from '../src/actions.ts';
import { record } from '../src/record.ts';
import type { S3 } from '../src/s3.ts';

const now = new Date('2026-12-24T18:00:00Z');
const store = (objects: Record<string, unknown>): S3 => ({
  list: async () => [],
  get: async (key) => {
    if (!(key in objects)) throw new Error('missing');
    return JSON.stringify(objects[key]);
  },
});

test('an empty list from a stopped check never reads as nothing waiting on you', async () => {
  const stale = store({
    'c/latest.json': { status: 'ok', ran_at: '2026-12-24T10:00:00Z', valid_until: '2026-12-24T11:30:00Z' },
    'c/rows.json': { generated_utc: '2026-12-24T10:00:00Z', rows: [] },
  });
  const shown = asks(await record(stale, 'c/', 'list of asks'), now);
  assert.match(shown, /out of date/);
  assert.doesNotMatch(shown, /Nothing is waiting/);
  const unreadable = asks(await record(store({}), 'c/', 'list of asks'), now);
  assert.match(unreadable, /could not be read/);
  assert.doesNotMatch(unreadable, /Nothing is waiting/);
});

test('an ask title is shown as text, never as markup', async () => {
  const fresh = store({
    'c/latest.json': { status: 'ok', ran_at: '2026-12-24T17:20:00Z', valid_until: '2026-12-24T18:50:00Z' },
    'c/rows.json': {
      generated_utc: '2026-12-24T17:20:00Z',
      rows: [{ repo: 'o/r', number: 7, title: '<script>x</script>', outcome: 'UNMET', reason: '' }],
    },
  });
  const shown = asks(await record(fresh, 'c/', 'list of asks'), now);
  assert.doesNotMatch(shown, /<script>/);
  assert.match(shown, /Waiting on you/);
});

test('a list read while fresh reads out of date once its valid-until passes, though the read is reused', async () => {
  const read = await record(
    store({
      'c/latest.json': { status: 'ok', ran_at: '2026-12-24T16:20:00Z', valid_until: '2026-12-24T17:59:00Z' },
      'c/rows.json': { generated_utc: '2026-12-24T16:20:00Z', rows: [] },
    }),
    'c/',
    'list of asks',
  );
  assert.match(asks(read, new Date('2026-12-24T17:58:00Z')), /Nothing is waiting/);
  assert.match(asks(read, now), /out of date/);
});

test('an ask links to its issue, and an ask due later is not counted as waiting', async () => {
  const { waiting } = await import('../src/actions.ts');
  const rows = [
    { repo: 'o/r', number: 7, title: 'p', outcome: 'UNMET', reason: 'answer the question' },
    { repo: 'o/r', number: 8, title: 'later', outcome: 'UNMET', reason: '', due: '2027-01-05' },
    { repo: 'o/r', number: 9, title: 'today', outcome: 'UNMET', reason: '', due: '2026-12-24' },
  ];
  const fresh = store({
    'c/latest.json': { status: 'ok', ran_at: '2026-12-24T17:20:00Z', valid_until: '2026-12-24T18:50:00Z' },
    'c/rows.json': { generated_utc: '2026-12-24T17:20:00Z', rows },
  });
  const shown = asks(await record(fresh, 'c/', 'list of asks'), now);
  assert.match(shown, /href="https:\/\/github.com\/o\/r\/issues\/7"/);
  assert.match(shown, /Waiting on you\. answer the question<\/td>/);
  assert.doesNotMatch(shown, /o\/r#8/);
  assert.match(shown, /1 more is due later, the first on 2027-01-05/);
  assert.equal(waiting(rows, now), 2);
});

const merge = {
  kind: 'merge',
  item: 'widgets#12',
  url: 'https://github.com/acme/widgets/pull/12',
  title: 'Show the price',
  step: 'button',
  command: 'gh pr merge 12 --repo acme/widgets',
  since: '2028-01-04T10:00:00Z',
};
const show = (rows: Record<string, unknown>[]) => asks({ rows, status: 'ok', ranAt: now, validUntil: now }, now);

test('a ready pull request is missing from Home or loses its place ahead of an ask', () => {
  const rows = [
    merge,
    {
      kind: 'ask',
      item: 'widgets#7',
      url: 'https://github.com/acme/widgets/issues/7',
      title: 'Renew the domain',
      step: 'open',
    },
  ];
  const shown = show(rows);
  assert.match(shown, /a pull request leaves it when it is merged/);
  assert.match(shown, /<th>To do<\/th><th>Where<\/th><th>How<\/th>/);
  assert.match(
    shown,
    /href="https:\/\/github.com\/acme\/widgets\/pull\/12"[^>]*>Show the price<\/a> \(no sentence yet\)<\/td><td>widgets#12<\/td><td>Merge it/,
  );
  assert.match(
    shown,
    /Merge it.*href="https:\/\/github.com\/acme\/widgets\/issues\/7"[^>]*>Renew the domain<\/a> \(no sentence yet\)<\/td><td>widgets#7<\/td><td>Open it/,
  );
  assert.doesNotMatch(shown, /gh pr merge/);
  assert.equal(waiting(rows, now), 2);
});

test('a sentence becomes markup or links to an unsafe address instead of the pull request', () => {
  for (const link of [
    'javascript:alert(1)',
    'http://example.org/',
    'https://user@example.org/',
    'https://:pass@example.org/',
  ]) {
    const shown = show([{ ...merge, say: 'Check <total>', link }]);
    assert.ok(shown.includes(`href="${merge.url}"`));
    assert.match(shown, />Check &#60;total&#62;<\/a>/);
    assert.doesNotMatch(shown, /Show the price|no sentence yet/);
  }
});

test('a blank or non-text sentence hides the title or loses the direct link', () => {
  const link = 'https://example.org/review';
  for (const say of ['', '  ', 1]) {
    const shown = show([{ ...merge, link, say }]);
    assert.ok(shown.includes(`href="${link}"`));
    assert.match(shown, />Show the price<\/a> \(no sentence yet\)/);
  }
});

test('a merge by command loses its command or treats it as markup', () => {
  const shown = show([{ ...merge, step: 'command', command: `echo "ok" && gh pr merge 12 --subject '<done>'` }]);
  assert.ok(
    shown.includes(
      'Run this: <code>echo &#34;ok&#34; &#38;&#38; gh pr merge 12 --subject &#39;&#60;done&#62;&#39;</code>',
    ),
  );
});

test('a bad address or unknown kind becomes a link or disappears from the count', () => {
  for (const change of [
    { url: 'javascript:alert(1)' },
    { url: 'http://github.com/' },
    { url: 'https://github.com.example/' },
    { url: 'https://user:password@github.com/' },
    { url: 'invalid' },
    { kind: 'other' },
    { step: 'command', command: null },
  ]) {
    const rows = [{ ...merge, ...change }];
    const shown = show(rows);
    assert.doesNotMatch(shown, /<a /);
    assert.match(shown, /<td>Show the price<\/td>.*can't be read/);
    assert.equal(waiting(rows, now), 1);
  }
});

test('a merge with no visible title or item still offers a merge instruction', () => {
  for (const change of [{ title: ' ' }, { item: null }]) {
    const shown = show([{ ...merge, ...change }]);
    assert.match(shown, /can't be read/);
    assert.doesNotMatch(shown, /<a |Merge it/);
  }
});

test('legacy due and outcome fields cannot hide a queued item', () => {
  const due = '2027-01-05';
  const rows = [
    { ...merge, due, outcome: 'MET' },
    { repo: 'o/r', number: 8, due },
  ];
  assert.match(show(rows), /Show the price.*1 more is due later, the first on 2027-01-05/);
  assert.equal(waiting(rows, now), 1);
});

test('scheduled and completed work inflates the waiting count or hides a bad start', () => {
  const rows = [
    { ...merge, say: 'Ready', starts: null, done: null },
    { ...merge, say: 'In three days', starts: '2026-12-27T08:00:00Z' },
    { ...merge, say: 'In an hour', starts: '2026-12-24T11:00:00-08:00', link: 'https://example.org/review' },
    { ...merge, say: 'Finished', done: '2026-12-24T17:00:00Z' },
    { ...merge, say: 'Bad start', starts: '2027-02-30T08:00:00Z' },
  ];
  const shown = show(rows);
  assert.equal(waiting(rows, now), 2);
  assert.match(shown, /<table>.*Ready.*Bad start.*<\/table>.*Scheduled.*Recently completed/);
  assert.doesNotMatch(shown, /In three days.*<\/table>|In an hour.*<\/table>|Finished.*<\/table>|due later|12:00 AM/);
  assert.match(
    shown,
    /Scheduled.*Dec 24, 11:00 AM PT.*href="https:\/\/example.org\/review"[^>]*>In an hour.*Dec 27 — <a [^>]*>In three days/,
  );
  assert.match(shown, /Recently completed.*Dec 24, 9:00 AM PT.*<a [^>]*>Finished/);
});

test('a scheduled command appears too early or stays hidden at its start', () => {
  const starts = '2026-12-24T19:00:00Z';
  const at = new Date(starts);
  const rows = [{ ...merge, step: 'command', starts }];
  const found = { rows, status: 'ok', ranAt: now, validUntil: at };
  const before = asks(found, now);
  assert.match(before, /Nothing is waiting.*Scheduled.*Show the price/);
  assert.doesNotMatch(before, /<table>|gh pr merge|Recently completed/);
  const ready = asks(found, at);
  assert.match(ready, /<table>.*Show the price.*Run this: <code>gh pr merge/);
  assert.doesNotMatch(ready, /Scheduled/);
  assert.equal(waiting(rows, at), 1);
});

test('a bad completion hides work or completed rows appear in record order', () => {
  const starts = '2026-12-27T08:00:00Z';
  const rows = [
    { ...merge, say: 'Older', done: '2026-12-24T08:00:00Z' },
    { ...merge, say: 'Newer', starts, done: '2026-12-24T17:00:00Z' },
    { ...merge, say: 'Unreadable finish', starts, done: 'bad' },
  ];
  assert.equal(waiting(rows, now), 1);
  const shown = show(rows);
  assert.match(shown, /Unreadable finish.*<\/table>.*Recently completed.*Newer.*12:00 AM PT.*Older/);
  assert.doesNotMatch(shown, /Scheduled/);
});
