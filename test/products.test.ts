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
  assert.match(shown, /gen-a \(no reading\), gen-b \(stopped reporting\)/);
});

test('a failing component is named, even when its product is on no page', () => {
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
  assert.match(shown, /Not on a page yet/);
  assert.match(shown, /z1 \(failing\)/);
  assert.doesNotMatch(shown, /z3/);
});

test('pending jobs alone cannot make the table known, and a failed check takes precedence', () => {
  const found = { ...fresh, rows: [row('Gen', 'a', 'error', 'pending')] };
  assert.match(products(found, now), /The table of components has no job in service\./);
  const failed = products({ ...found, status: 'error' }, now);
  assert.match(failed, /Its check says error/);
  assert.doesNotMatch(failed, /no job in service/);
});

test('a non-text lifecycle neither counts as working nor hides a job needing attention', () => {
  const rows = [
    { ...row('Gen', 'a', 'ok'), lifecycle: null },
    { ...row('Gen', 'b', 'attention'), lifecycle: 1 },
  ];
  const shown = products({ ...fresh, rows }, now);
  assert.match(shown, /<td>0<\/td><td>1<\/td><td>2<\/td>/);
  assert.match(shown, /b \(failing\)/);
  assert.match(shown, /a \(no lifecycle\)/);
  assert.match(shown, /b \(no lifecycle\)/);
});

test('an old table of components says it is out of date above the rows', () => {
  const shown = products({ ...fresh, validUntil: new Date('2026-12-24T17:00:00Z'), rows: [row('A', 'a', 'ok')] }, now);
  assert.match(shown, /out of date/);
});

test('a component name is shown as text, never as markup', () => {
  const shown = products({ ...fresh, rows: [row('<b>P</b>', '<script>x</script>', 'error')] }, now);
  assert.doesNotMatch(shown, /<script>|<b>/);
});

test('parts judged by one shared check share one row, and a long result shows its first failing line', async () => {
  const { components } = await import('../src/products.ts');
  const shared = (id: string) => ({
    ...row('Praxis', id, 'attention'),
    check_id: 'shared-metrics',
    summary: 'compare: no good run; check: no good run',
  });
  const html = components(
    {
      ...fresh,
      rows: [
        shared('a'),
        shared('b'),
        { ...row('Praxis', 'n', 'error'), check_id: 'n', summary: `18 of 24 ok. first fault here; ${'x'.repeat(300)}` },
      ],
    },
    ['Praxis'],
    now,
  );
  assert.equal(html.match(/<summary>compare: no good run<\/summary>/g)?.length, 1);
  assert.match(html, /a, b \(one check: shared-metrics\)/);
  assert.match(html, /<summary>first fault here<\/summary>/);
});

test("a red judged hours ago shows its age and when it is judged next, so a recovered subject isn't read as broken now", () => {
  const shown = products(
    {
      ...fresh,
      rows: [{ ...row('Zeta', 'z1', 'error'), ran_at: '2026-12-24T06:00:00Z', cadence_minutes: 1440 }],
    },
    now,
  );
  assert.match(shown, /z1 \(failing, judged 12 h ago, next in 12 h\)/);
});
