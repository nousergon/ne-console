import assert from 'node:assert/strict';
import { test } from 'node:test';
import { block } from '../src/changes.ts';

test('the change log links each merge to its own pull request and never hides a line it could not read', () => {
  const html = block(
    '2026-12-29\tplan: the <added> issues (#69)\n2026-02-31\tbad day (#3)\n2026-12-28\tfirst (#1)\tsecond (#2)\n',
  );
  assert.match(
    html,
    /<td>2026-12-29<\/td><td><a href="https:\/\/github.com\/nousergon\/ne-console\/pull\/69"[^>]*>plan: the &#60;added&#62; issues<\/a>/,
  );
  assert.match(html, /pull\/2"[^>]*>first \(#1\)\tsecond<\/a>/);
  assert.doesNotMatch(html, /bad day/);
  assert.match(html, /Not known: 1 of its 3 lines could not be read/);
  assert.match(block('junk\n'), /Not known: no line/);
  assert.match(block(undefined), /Not known: this console was not built with its change log/);
});
