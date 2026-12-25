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

test('a stalled Praxis leads the first line of Home and of the Praxis page', async () => {
  const { page: praxisPage } = await import('../src/praxis.ts');
  const until = new Date(now.getTime() + 3_600_000);
  const at = new Date(now.getTime() - 60_000).toISOString();
  const builder = {
    praxis: {
      generated_utc: at,
      cadence_minutes: 30,
      rows: [
        { table: 'day', day: '2026-12-24', landed: 54 },
        {
          table: 'alert',
          alert: 'sweep-producer-failure:praxis-stalled',
          message: 'stall_minutes is 355 (at least 180.0).',
        },
      ],
    },
    shipru: {},
  };
  const html = page(
    {
      waiting: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      lines: [],
      components: { rows: [], status: 'ok', ranAt: now, validUntil: until },
      trading: { reconciliations: [], champions: [], problems: [] } as never,
      costs: { ledger: {}, minutes: {}, problem: 'unread' },
      praxis: builder,
    },
    now,
  );
  const first = (body: string) => /<p class="verdict"[^>]*>([^<]*)/.exec(body)?.[1] ?? '';
  assert.match(first(html), /^Praxis is stalled/);
  assert.match(first(praxisPage(builder, '', now)), /^Praxis is stalled/);
});
