import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '../src/record.ts';
import { page } from '../src/router.ts';

function render(detail: Json[]) {
  const now = new Date('2026-12-31T12:00:00Z');
  const day = '2026-12-30';
  const rows = [
    { day, model: 'ALL', category: 'ALL', source: 'ALL', state: 'complete' },
    ...detail.map((row) => ({ day, category: 'program', source: 'router', ...row })),
  ];
  return page({ rows, written: now.toISOString(), daily: {}, funded: {} }, '', now);
}

test('32 failed calls cannot look like a working model with zero spend', () => {
  const html = render([
    { model: 'down', calls: 30, calls_failed: 30, calls_unpriced: 30, spend_usd: 0 },
    { model: 'down', source: 'trace', calls: 2, calls_failed: 2 },
  ]);
  assert.ok(html.includes('<td style="background:#fdd8d8">down</td><td>32</td><td>32 of 32</td><td>not known</td>'));
});

test('four failures in four calls do not turn the model red', () => {
  const html = render([{ model: 'small', calls: 4, calls_failed: 4, spend_usd: 0 }]);
  assert.ok(html.includes('<td>small</td><td>4</td><td>4 of 4</td><td>$0.00</td>'));
});

test('one missing failure count makes the whole model unknown while unpriced calls still add up', () => {
  const html = render([
    { model: 'mixed', source: 'trace', calls: 3 },
    { model: 'mixed', calls: 8, calls_failed: 8, calls_unpriced: 4, spend_usd: 1 },
  ]);
  assert.ok(html.includes('<td>mixed</td><td>11</td><td>not known</td><td>$1.00 + 7 unpriced</td>'));
});

const busiest = Array.from({ length: 12 }, (_, i) => ({ model: `m${i}`, calls: 20, calls_failed: 0 }));

test('the two models left out of fourteen are counted below the table with their calls and failures', () => {
  const html = render([
    { model: 'first', calls: 11, calls_failed: 10 },
    { model: 'second', calls: 12, calls_failed: 10 },
    ...busiest,
  ]);
  const [, byModel] = html.split('<h2>By model,');
  assert.ok(byModel);
  assert.doesNotMatch(byModel, />first<|>second</);
  assert.ok(
    html.includes('</table><p class="note">2 more models with 23 calls are not shown, 20 of these failed.</p>'),
  );
});

test('the cutoff ignores idle models and never reports missing failures as zero', () => {
  const rows = [...busiest, { model: 'idle', calls: 0 }];
  assert.doesNotMatch(render(rows), /more model/);
  assert.match(
    render([...rows, { model: 'extra', calls: 1 }]),
    /1 more model with 1 call is not shown, how many failed is not known/,
  );
});
