import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cell, usageDay, usageEnd } from '../src/blocks.ts';

test('a record cannot plant a script link in a page, and a link out opens a new tab that cannot reach back', () => {
  assert.equal(cell({ text: 'x', href: 'javascript:alert(1)' }), 'x');
  assert.equal(
    cell({ text: 'a"b', href: 'https://example.org/"' }),
    '<a href="https://example.org/&#34;" target="_blank" rel="noopener noreferrer">a&#34;b</a>',
  );
});

test('a usage day is named by its end, so a current day never reads as two days old', () => {
  const row = { day: '2026-12-25', day_end: '2026-12-27T03:00:00+00:00' };
  assert.equal(usageEnd(row), '2026-12-26');
  assert.deepEqual(usageDay(row, new Date('2026-12-27T21:00:00Z')), {
    said: 'the day ending Dec 26, 7 PM PST',
    late: false,
  });
  assert.equal(usageDay(row, new Date('2026-12-28T06:00:00Z')).late, true);
});
