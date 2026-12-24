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

test('home does not say no component needs someone while one cannot be told', () => {
  const until = new Date(now.getTime() + 3_600_000);
  const html = page(
    {
      waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      lines: [],
      components: {
        rows: [{ lifecycle: 'in-service', state: 'unknown', product: 'Gen', component_id: 'gen' }],
        status: 'ok',
        ranAt: now,
        validUntil: until,
      },
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: { praxis: {}, shipru: {}, problem: 'unread' },
    },
    now,
  );
  assert.doesNotMatch(html, /no component needs someone/);
  assert.match(html, /1 can&#39;t be told/);
});
