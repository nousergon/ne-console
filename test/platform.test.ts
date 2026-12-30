import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, read } from '../src/platform.ts';
import { text } from '../src/text.ts';

const generated = '2026-12-30T11:33Z';
const now = new Date('2026-12-30T11:45Z');
const timer = { kind: 'timer', enabled_state: 'enabled', started_by: [], last_trigger: '2026-12-20', changed: '' };

function render(units: Record<string, unknown>[]): string {
  const found = { status: 'ok', ran_at: generated, summary: `${units.length} units read` };
  return page(
    { units, unitsAt: generated, checks: [{ id: 'box-units', found }], faults: { rows: {}, check: {} } },
    '',
    now,
  );
}

test('recent, disabled and triggered units are not removal candidates even when one date is old', () => {
  const html = render([
    { ...timer, unit: 'old.timer' },
    { ...timer, unit: 'recent.timer', last_trigger: '2026-12-29', changed: '2026-11-01' },
    { ...timer, unit: 'disabled.timer', enabled_state: 'disabled', last_trigger: '2026-11-01' },
    { ...timer, unit: 'child.service', kind: 'service', started_by: ['old.timer'] },
    { ...timer, unit: 'boundary.timer', changed: '2026-12-23T11:33:00Z' },
    { ...timer, unit: 'older.service', kind: 'service', last_trigger: null, changed: '2026-12-19T23:00:00Z' },
    { ...timer, unit: '<script>.timer', last_trigger: '' },
  ]);
  assert.ok(html.includes('&#60;script&#62;.timer'));
  assert.ok(!html.includes('<script>'));
  const out = text(html);
  assert.match(out, /## Not run in 7 days\n.*candidates.*not faults/i);
  assert.deepEqual(
    out.split('\n').filter((line) => /\.(timer|service) \|/.test(line)),
    [
      '| <script>.timer | timer | never |',
      '| older.service | service | 2026-12-19 |',
      '| old.timer | timer | 2026-12-20 |',
    ],
  );
});

test('an unreadable date cannot turn a unit into a removal candidate', () => {
  const out = text(
    render([
      { ...timer, unit: 'bad.timer', last_trigger: 'soon' },
      { ...timer, unit: 'bad2.timer', changed: '2026-02-30' },
    ]),
  );
  assert.match(out, /Left out 2 with unreadable dates\.\nNone\n/);
  assert.doesNotMatch(out, /bad2?\.timer|soon/);
});

test('an unreadable units record leaves Not run in 7 days unknown instead of saying None', async () => {
  const found = await read({
    list: async () => [],
    async get() {
      throw new Error('S3 answered 404');
    },
  });
  const out = text(page(found, '', now));
  assert.match(out, /## Not run in 7 days\n.*not known/);
});
