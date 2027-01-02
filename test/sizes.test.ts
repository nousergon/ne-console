import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWN } from '../src/main.ts';
import { sizes } from '../src/sizes.ts';
import { text } from '../src/text.ts';

const at = '2026-12-28T18:00:00Z';
const now = new Date(at);
const issue = { repo: 'app', number: 1, level: 4, written_at: at, landed_at: null };
const shown = (rows: unknown[]) => text(sizes({ generated_utc: at, rows }, now));

test('Shipru shows the written share and both size counts after the daily share in plain text', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ...issue,
    number: i + 1,
    level: i < 8 ? 1 : 4,
    landed_at: i === 9 ? at : null,
  }));
  const s3 = {
    list: async () => [],
    get: async (key: string) => {
      if (key !== 'ops/checks/issue-ledger/levels.json') throw new Error('NoSuchKey');
      return JSON.stringify({ generated_utc: at, rows });
    },
  };
  const page = await OWN.shipru?.({ sources: {}, s3 }, now, () => {}, new URLSearchParams());
  assert.ok(page);
  assert.match(page, /day by day<\/h2>.*?<h2>Issues by size, last 7 days<\/h2>.*?<h2>Which model solves/s);
  assert.ok(
    text(page).includes(`## Issues by size, last 7 days
2 of 10 issues written had size 3 or more (20%)
| Size | Written | Landed |
| --- | --- | --- |
| 1 | 8 | 0 |
| 2 | 0 | 0 |
| 3 | 0 | 0 |
| 4 | 2 | 1 |
| 5 | 0 | 0 |

## Which model solves`),
  );
});

test('a recent landing of an older issue gives no written percentage', () => {
  const report = shown([{ ...issue, written_at: '2026-12-19T18:00:00Z', landed_at: '2026-12-27T18:00:00Z' }]);
  assert.match(report, /No issues were written\./);
  assert.doesNotMatch(report, /%/);
  assert.ok(report.includes('| 4 | 0 | 1 |'));
});

test('missing, stale or malformed levels cannot show zero counts or a percentage', () => {
  for (const found of [
    {},
    { generated_utc: at, rows: {} },
    { generated_utc: '2026-12-28T14:00:00Z', rows: [issue], cadence_minutes: 300 },
  ]) {
    const report = sizes(found, now);
    assert.match(report, /Not known: .+/);
    assert.doesNotMatch(report, /<table>|issues were written|%/);
  }
});

test('duplicates cannot hide a later landing or inflate counts alongside unrated and invalid rows', () => {
  const first = { ...issue, written_at: '2026-12-21T18:00:00Z', landed_at: at };
  const report = shown([
    { ...first, landed_at: null },
    first,
    first,
    { ...issue, repo: 'other', level: null },
    { ...issue, number: 2, level: 2, landed_at: '2026-12-28T18:00:01Z' },
    { ...issue, number: 3, level: '3' },
    { ...issue, number: 4, level: 6 },
    { ...issue, number: 5, written_at: '2026-12-26' },
    { ...issue, number: 6, written_at: undefined },
    { ...issue, number: 7, landed_at: undefined },
  ]);
  assert.match(report, /1 of 2 issues written had size 3 or more \(50%\)/);
  for (const row of ['| 4 | 1 | 1 |', '| 2 | 1 | 0 |', '| Not rated | 1 | 0 |', 'Left out 5 invalid rows']) {
    assert.ok(report.includes(row));
  }
});
