import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cell } from '../src/blocks.ts';

test('a record cannot plant a script link in a page', () => {
  assert.equal(cell({ text: 'x', href: 'javascript:alert(1)' }), 'x');
  assert.equal(
    cell({ text: 'a"b', href: 'https://example.org/"' }),
    '<a href="https://example.org/&#34;" rel="noreferrer">a&#34;b</a>',
  );
});
