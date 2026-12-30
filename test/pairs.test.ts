import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairs } from '../src/pairs.ts';

const row = (whose: string, writer: string, size: string, first_refused: number, first_reviews: number) => ({
  table: 'pair',
  whose,
  writer,
  reviewer: 'rev',
  size,
  first_refused,
  first_reviews,
  refused: first_refused,
  reviews: first_reviews,
  since: '2026-12-02T00:00:00Z',
  days: 28,
});

test('a pair is refused by the sum of its counts over sizes, never an average of shares, and own and threads stay apart', () => {
  const html = pairs([
    row('own', 'a', 'under 100', 1, 10),
    row('own', 'a', '300 and more', 9, 30),
    row('own', 'b', 'under 100', 9, 90),
    row('own', 'c', 'under 100', 3, 3),
    row('threads', 'a', 'under 100', 0, 20),
  ]);
  const own = html.slice(html.indexOf('Shipru&#39;s own changes'), html.indexOf('Our threads&#39;'));
  assert.match(own, /<td>a<\/td><td>rev<\/td><td>25\.0% \(10 of 40\)/);
  assert.ok(own.indexOf('<td>a<') < own.indexOf('<td>b<'), 'the worst pair comes first');
  assert.match(own, /too few \(3 of 3\)/);
  assert.match(html, /Our threads&#39; changes<\/h3><table>.*<td>a<\/td><td>rev<\/td><td>0\.0% \(0 of 20\)/);
  assert.match(html, /<td>300 and more<\/td><td>a<\/td><td>rev<\/td><td>30\.0% \(9 of 30\)/);
  assert.match(pairs([]), /Not known: the record has no pair rows/);
});

test('a pair row with a missing count is left out and reported, never read as zero', () => {
  const broken = { ...row('own', 'a', 'under 100', 5, 10), first_reviews: undefined };
  const html = pairs([broken, row('own', 'a', 'under 100', 1, 10)]);
  assert.match(html, /10\.0% \(1 of 10\)/);
  assert.match(html, /Not known: 1 of the 2 pair rows had a missing or broken count/);
});
