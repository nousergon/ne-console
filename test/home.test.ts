import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/home.ts';

const now = new Date('2026-12-24T18:00:00Z');

test('home never says nothing waits or nothing is broken when its records could not be read', () => {
  const unread = { rows: [], unread: 'The record could not be read.' };
  const html = page(
    {
      waiting: unread,
      lines: [],
      components: unread,
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: { praxis: {}, shipru: {}, problem: 'unread' },
    },
    now,
  );
  assert.doesNotMatch(html, /nothing waits for you|no component needs someone|inside budget/);
  assert.match(html, /the asks could not be read/);
  assert.match(html, /the components could not be read/);
  assert.match(html, /spend is not known/);
});
