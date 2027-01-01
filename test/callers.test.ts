import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '../src/record.ts';
import { page } from '../src/router.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-12-10T12:00:00Z');
const total = (day: number, state = 'complete') => ({
  day: `2026-12-0${day}`,
  model: 'ALL',
  category: 'ALL',
  source: 'ALL',
  state,
});
const detail = (day: number, app: string) => ({
  day: total(day).day,
  app,
  model: 'm',
  category: 'writer',
  source: 'router',
  calls: 100,
  calls_failed: 1,
  spend_usd: 2,
});
const tokens = { input_tokens: 12_000_000, cached_tokens: 4_000_000, output_tokens: 2_000_000 };

function section(rows: Json[], written = now.toISOString()) {
  const html = page({ rows, written, daily: {}, funded: {} }, '', now);
  const match = /## Who uses which model, last (.*?)\n## By kind of work,/s.exec(text(html));
  assert.ok(match?.[1]);
  return match[1].trimEnd();
}

test('shares use new input plus output across days and rank models before callers', () => {
  const result = section([
    total(2),
    total(1),
    { ...detail(1, 'a'), ...tokens, model: 'small' },
    { ...detail(2, 'b'), ...tokens, input_tokens: 52_000_000, cached_tokens: 44_000_000 },
    { ...detail(1, 'a'), ...tokens },
    { ...detail(2, 'a'), ...tokens, input_tokens: 22_000_000 },
  ]);
  assert.match(result, /^2 complete days/);
  assert.deepEqual(result.split('\n').slice(-3), [
    '| a | m | 200 | 2 (1%) | 26.0M | 8.0M | 4.0M | 75% | $4.00 |',
    '| b | m | 100 | 1 (1%) | 8.0M | 44.0M | 2.0M | 25% | $2.00 |',
    '| a | small | 100 | 1 (1%) | 8.0M | 4.0M | 2.0M | 100% | $2.00 |',
  ]);
});

test('partial days, duplicate totals and rollups cannot displace or inflate the newest seven complete days', () => {
  const result = section([
    total(9, 'partial'),
    total(8),
    ...Array.from({ length: 8 }, (_, i) => total(i + 1)),
    detail(9, 'partial'),
    detail(1, 'old'),
    { ...detail(8, 'rollup'), source: 'ALL' },
    { ...detail(8, 'rollup'), category: 'ALL' },
    { ...detail(8, 'rollup'), model: 'ALL' },
    detail(2, 'included'),
  ]);
  assert.match(result, /^7 complete days.*included \| m/s);
  assert.doesNotMatch(result, /partial|old|rollup/);
});

test('missing or impossible token counts keep calls and failures without reporting zero tokens', () => {
  const result = section([
    total(1),
    { ...detail(1, 'a'), ...tokens },
    detail(1, 'a'),
    { ...detail(1, 'a'), ...tokens, cached_tokens: 13_000_000 },
    detail(1, ''),
    detail(1, 'unknown'),
  ]);
  assert.match(result, /^1 complete day\n/);
  assert.ok(result.includes('a | m | 300 | 3 (1%) | 8.0M+ | 4.0M+ | 2.0M+ | 100% | $6.00'));
  assert.ok(result.includes('no caller recorded | m | 200 | 2 (1%) | – | – | – | – | $4.00'));
  assert.ok(result.endsWith('+ some calls have no token count'));
});

test('impossible failures and unpriced calls cannot read as a valid rate and zero spend', () => {
  const result = section([total(1), { ...detail(1, 'a'), calls_failed: 101, calls_unpriced: 100, spend_usd: 0 }]);
  assert.ok(result.includes('a | m | 100 | – | – | – | – | – | not known'));
});

test('stale usage cannot show caller rows', () => {
  const result = section([total(1), detail(1, 'expired')], '2026-11-01T12:00:00Z');
  assert.doesNotMatch(result, /expired|Caller/);
});
