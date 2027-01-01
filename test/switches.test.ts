import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/shipru.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-12-28T18:00:00Z');
const render = (rows: unknown[]) => page({ generated_utc: now.toISOString(), rows }, '', '', now);
const settings = { write: ['<a>'], review: ['b&'], parallel: 2 };
const allowed = { write: ['<a>', 'b&'], review: ['b&', '<a>'], parallel: 4 };
const row = { table: 'switches', allowed, settings, now: settings, chosen: false, wrong: null };

test('a missing, ambiguous or malformed row never passes for settings in force', () => {
  for (const rows of [
    [],
    [row, row],
    [{ ...row, allowed: null }],
    [{ ...row, settings: { ...settings, write: [] } }],
    [{ ...row, now: { ...settings, review: ['b', 1] } }],
    [{ ...row, now: { ...settings, parallel: 1.5 } }],
    [{ ...row, chosen: 'false' }],
    [{ ...row, wrong: false }],
  ])
    assert.match(text(render(rows)), /## Settings in force\nnot known\n/);
});

test('writer and reviewer names are escaped even when nobody changed the defaults', () => {
  const page = render([row]);
  assert.match(page, /<td>&#60;a&#62;<\/td><td>b&#38;<\/td>/);
  assert.doesNotMatch(page, /<a>|Defaults|changed the defaults/);
});

test('plain text keeps the actual order, defaults and warning when the chosen settings failed', () => {
  const current = { write: allowed.review, review: allowed.write, parallel: 3 };
  const page = render([{ ...row, chosen: true, now: current, wrong: '<reason>' }]);
  assert.doesNotMatch(page, /<reason>/);
  const plain = text(page);
  assert.match(plain, /A person changed the defaults/);
  assert.match(plain, /Shipru does not follow the chosen settings\. <reason>/);
  assert.ok(plain.includes('| Now | b& → <a> | <a> → b& | 3 |'));
  assert.ok(plain.includes('| Defaults | <a> | b& | 2 |'));
});
