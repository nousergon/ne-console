import assert from 'node:assert/strict';
import { test } from 'node:test';
import { products } from '../src/products.ts';

const now = new Date('2026-12-24T18:00:00Z');
const fresh = { status: 'ok', ranAt: new Date('2026-12-24T17:35:00Z'), validUntil: new Date('2026-12-24T19:05:00Z') };
const row = (product: string, component_id: string, state: string, lifecycle = 'in-service') => ({
  product,
  component_id,
  state,
  lifecycle,
});

test('a product whose components have no result reads as not known, never as fine', () => {
  const shown = products({ ...fresh, rows: [row('Gen', 'gen-a', 'unknown'), row('Gen', 'gen-b', 'stale')] }, now);
  assert.match(shown, /<td>0<\/td><td>0<\/td><td>2<\/td>/);
  assert.match(shown, /gen-a \(unknown\), gen-b \(stale\)/);
});

test('a product with a failing component is listed first and names it', () => {
  const shown = products(
    {
      ...fresh,
      rows: [
        row('Alpha', 'a1', 'ok'),
        row('Zeta', 'z1', 'attention'),
        row('Zeta', 'z2', 'ok'),
        row('Zeta', 'z3', 'pending-thing', 'pending'),
      ],
    },
    now,
  );
  assert.ok(shown.indexOf('Zeta') < shown.indexOf('Alpha'));
  assert.match(shown, /z1 \(attention\)/);
  assert.doesNotMatch(shown, /z3/);
});

test('an old table of components says it is out of date above the rows', () => {
  const shown = products({ ...fresh, validUntil: new Date('2026-12-24T17:00:00Z'), rows: [row('A', 'a', 'ok')] }, now);
  assert.match(shown, /out of date/);
});

test('a component name is shown as text, never as markup', () => {
  const shown = products({ ...fresh, rows: [row('<b>P</b>', '<script>x</script>', 'error')] }, now);
  assert.doesNotMatch(shown, /<script>|<b>/);
});
