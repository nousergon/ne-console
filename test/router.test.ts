import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarDay, type Json } from '../src/record.ts';
import { page, usageDays } from '../src/router.ts';

const now = new Date('2026-12-31T12:00:00Z');
const check = { ran_at: now.toISOString(), cadence_minutes: 60 };

function render(detail: Json[], models: Json = {}) {
  const day = '2026-12-30';
  const rows = [
    { day, model: 'ALL', category: 'ALL', source: 'ALL', state: 'complete' },
    ...detail.map((row) => ({ day, category: 'program', source: 'router', ...row })),
  ];
  return page({ rows, written: now.toISOString(), daily: {}, models }, '', now);
}

test('calendarDay rejects impossible, unpadded and non-text dates but accepts leap day', () => {
  assert.equal(calendarDay('2027-02-30'), undefined);
  assert.equal(calendarDay('2027-2-3'), undefined);
  assert.equal(calendarDay(20270203), undefined);
  assert.equal(calendarDay('2024-02-29'), '2024-02-29');
});

test('a complete total on an impossible day is not counted', () => {
  const total = { model: 'ALL', category: 'ALL', source: 'ALL', state: 'complete' };
  const valid = { ...total, day: '2027-02-28' };
  assert.deepEqual(usageDays([valid, { ...total, day: '2027-02-30' }]).totals, [valid]);
});

test('a passing model check shows a green yes with its summary', () => {
  const html = render([], { ...check, status: 'ok', summary: 'All responded', findings: [] });
  assert.ok(html.includes('background:#d7f5dd"><b>yes</b><span>Models answer</span><small>All responded</small>'));
  assert.match(html, /every model answers/);
  assert.match(html, /The check names no model\./);
});

test('a model needing attention turns the tile and verdict red and names the failure', () => {
  const html = render([], {
    ...check,
    status: 'attention',
    summary: 'One timeout',
    findings: [{ key: 'slow', detail: 'Timed out' }],
  });
  assert.match(html, /class="verdict" style="background:#fdd8d8">.*the model check says: One timeout/);
  assert.ok(html.includes('background:#fdd8d8"><b>no</b><span>Models answer</span><small>One timeout</small>'));
  assert.match(
    html,
    /Models that do not answer.*<th>Model<\/th><th>What it says<\/th>.*>slow<\/td><td>Timed out<\/td>/,
  );
});

test('a failed check with malformed findings still explains the failure below the heading', () => {
  const html = render([], { ...check, status: 'attention', summary: 'Check interrupted', findings: {} });
  assert.match(html, /Models that do not answer.*The check names no model\. Check interrupted/);
});

test('a late model check cannot repeat an old failure', () => {
  const html = render([], {
    ...check,
    ran_at: '2026-12-31T09:00:00Z',
    status: 'attention',
    summary: 'Old failure',
    findings: [{ key: 'slow', detail: 'Timed out' }],
  });
  assert.ok(html.includes('<b>not known</b><span>Models answer</span>'));
  assert.doesNotMatch(html, /Old failure|Timed out/);
});

test('a row of failed calls without a price cannot hide the spend of its kind of work', () => {
  const html = render([
    { model: 'mixed', calls: 90, calls_failed: 0, spend_usd: 2 },
    { model: 'mixed', source: 'trace', calls: 5, calls_failed: 5, calls_unpriced: 5 },
  ]);
  assert.ok(html.includes('<td>program</td><td>95</td><td>$2.00</td><td>0</td>'));
});

test('one failure in three calls without a price leaves all three unpriced', () => {
  const html = render([
    { model: 'mixed', source: 'trace', calls: 3, calls_failed: 1 },
    { model: 'mixed', calls: 8, calls_failed: 0, spend_usd: 1 },
  ]);
  assert.ok(html.includes('<td>program</td><td>11</td><td>$1.00 + 3 unpriced</td><td>3</td>'));
});

test('invalid prices and missing failure counts cannot make calls look free', () => {
  const html = render([
    { model: 'mixed', calls: 3, spend_usd: -1 },
    { model: 'mixed', source: 'trace', calls: 4, calls_failed: 0, spend_usd: '0' },
  ]);
  assert.ok(html.includes('<td>program</td><td>7</td><td>not known</td><td>7</td>'));
});
