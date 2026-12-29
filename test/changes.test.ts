import assert from 'node:assert/strict';
import { test } from 'node:test';
import { block } from '../src/changes.ts';

test('the change log links each merge to its pull request, drops a malformed line, and is never empty when the build wrote none', () => {
  const html = block('2026-12-29\tplan: the <added> issues (#69)\nnot a line\n2026-12-28\tbump the lib\n');
  assert.match(
    html,
    /<td>2026-12-29<\/td><td><a href="https:\/\/github.com\/nousergon\/ne-console\/pull\/69"[^>]*>plan: the &#60;added&#62; issues<\/a>/,
  );
  assert.match(html, /<td>2026-12-28<\/td><td>bump the lib<\/td>/);
  assert.doesNotMatch(html, /not a line/);
  assert.match(block(undefined), /Not known: this console was not built with its change log/);
});
