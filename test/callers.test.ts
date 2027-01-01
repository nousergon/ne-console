import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/models.ts';
import type { Json } from '../src/record.ts';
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
  const html = page({ rows, written, daily: {}, models: {} }, [], now);
  const match = /## Who uses which model, (?:last )?(.*)$/s.exec(text(html));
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
  const result = section([total(1), { ...detail(1, 'a'), calls_failed: 101, spend_usd: undefined }]);
  assert.ok(result.includes('a | m | 100 | – | – | – | – | – | not known'));
});

test('a later day of failed calls cannot hide the caller plan', () => {
  const result = section([
    total(1),
    total(2),
    { ...detail(1, 'a'), ...tokens, spend_usd: 0 },
    { ...detail(2, 'a'), calls_failed: 100, spend_usd: undefined },
  ]);
  assert.match(result, /a \| m \| 200 .*on a plan/);
});

test('stale usage cannot show caller rows', () => {
  const result = section([total(1), detail(1, 'expired')], '2026-11-01T12:00:00Z');
  assert.doesNotMatch(result, /expired|Caller/);
  assert.match(result, /^complete days not known\nNot known: The model usage table is out of date/);
});

test('provider prefixes cannot split one model into separate shares', () => {
  const result = section([
    total(1),
    { ...detail(1, 'a'), model: 'openai/m', input_tokens: 30, cached_tokens: 0, output_tokens: 0 },
    { ...detail(1, 'b'), input_tokens: 10, cached_tokens: 0, output_tokens: 0 },
  ]);
  assert.match(result, /a \| m \| .*75%/);
  assert.match(result, /b \| m \| .*25%/);
});

test('model names keep other prefixes and prefixes with no name after them', () => {
  const result = section([
    total(1),
    { ...detail(1, 'a'), model: 'deepseek-ai/m' },
    { ...detail(1, 'a'), model: 'openai/responses/' },
  ]);
  assert.ok(result.includes('a | deepseek-ai/m |'));
  assert.ok(result.includes('a | openai/responses/ |'));
});

test('probes count each model once without taking a share', () => {
  const result = section([
    total(1),
    { ...detail(1, 'a'), ...tokens },
    { ...detail(1, 'probe'), ...tokens, model: 'openai/responses/m' },
    { ...detail(1, 'probe'), ...tokens },
    { ...detail(1, 'probe'), model: 'other' },
  ]);
  assert.doesNotMatch(result, /probe/);
  assert.match(result, /a \| m \| .*100%/);
  assert.ok(result.includes('Test calls: 300 on 2 models, 3 failed.'));
});

test('nine calls still count in shares and ten calls across names and days stay visible', () => {
  const result = section([
    total(1),
    total(2),
    { ...detail(1, 'a'), ...tokens, calls: 5 },
    { ...detail(2, 'a'), model: 'anthropic/m', calls: 5 },
    { ...detail(1, 'small'), ...tokens, calls: 9 },
  ]);
  assert.ok(result.includes('a | m | 10 | 2 (20%) | 8.0M+ | 4.0M+ | 2.0M+ | 50%'));
  assert.doesNotMatch(result, /small/);
  assert.ok(result.includes('1 more row with 9 calls is not shown, 1 of these failed.'));
});

test('missing counts in test calls and hidden rows cannot read as zero', () => {
  const result = section([
    total(1),
    { ...detail(1, 'probe'), calls: undefined },
    { ...detail(1, 'small'), calls: 2, calls_failed: undefined },
    { ...detail(1, 'small'), calls: 3 },
    { ...detail(1, 'other'), calls: 1 },
  ]);
  assert.ok(result.includes('No caller rows to show.'));
  assert.ok(result.includes('Test calls: – on 1 model, how many failed is not known.'));
  assert.ok(result.includes('2 more rows with 6 calls are not shown, how many failed is not known.'));
});

test('hiding a caller cannot hide missing token counts from the share calculation', () => {
  const result = section([total(1), { ...detail(1, 'a'), ...tokens }, { ...detail(1, 'small'), calls: 9 }]);
  assert.ok(result.includes('+ some calls have no token count'));
});
