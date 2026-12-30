import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COSTS, MONTHLY, page, read } from '../src/costs.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-12-01T12:00:00Z');
function store(files: Record<string, unknown>, reads: string[] = []): S3 {
  return {
    async list(prefix) {
      return prefix === MONTHLY ? Object.keys(files).map((name) => ({ key: prefix + name, modified: now })) : [];
    },
    async get(key) {
      if (key === COSTS) return JSON.stringify({ generated_at: now, rows: [{ line_id: 'total', mtd_usd: 7 }] });
      if (key.startsWith(MONTHLY)) {
        const name = key.slice(MONTHLY.length);
        reads.push(name);
        const body = files[name];
        if (body !== undefined) return typeof body === 'string' ? body : JSON.stringify(body);
      }
      throw new Error('S3 answered 404');
    },
  };
}

test('closed months show the newest first and only the three largest lines, with service names escaped', async () => {
  const found = await read(
    store({
      '2026-10.json': {
        billing_period: '2026-10',
        total: 200,
        by_service: { CloudWatch: 5, Tax: 13.6, EC2: 90, S3: 20 },
      },
      '2026-11.json': { total: 80, by_service: { '<script>': 10 } },
    }),
  );
  const out = page(found, now);
  assert.match(out, /&#60;script&#62; \$10/);
  assert.match(
    text(out),
    /\| 2026-11 \| \$80 \| <script> \$10 \|\n\| 2026-10 \| \$200 \| EC2 \$90, S3 \$20, Tax \$14 \|/,
  );
});

test('unreadable closed months keep their reasons and cannot contribute figures', async () => {
  const found = await read(
    store({
      '2026-09.json': 'broken JSON',
      '2026-08.json': { total: '80', by_service: { Tax: 50 } },
      '2026-07.json': undefined,
    }),
  );
  const out = text(page(found, now));
  assert.match(out, /Spent this month: \$7 /);
  assert.match(out, /2026-09 \| Not known: the record could not be read/);
  assert.match(out, /2026-08 \| Not known: the record has no numeric total/);
  assert.match(out, /2026-07 \| Not known: the record could not be read/);
  assert.match(out, /## Closed months\nNot known: no closed month can be read/);
  assert.doesNotMatch(out, /404|broken JSON|\$(0|50|80)\b/);
});

test('unrelated keys and invalid months cannot displace the newest 24 closed months', async () => {
  const reads: string[] = [];
  const files: Record<string, unknown> = {
    'notes.json': {},
    '2026-13.json': {},
    '2026-00.json': {},
    '2023-12.json': {},
  };
  for (const year of [2024, 2025]) {
    for (let month = 1; month <= 12; month++)
      files[`${year}-${String(month).padStart(2, '0')}.json`] = { total: month };
  }
  await read(store(files, reads));
  assert.equal(reads.length, 24);
  assert.equal(reads[0], '2025-12.json');
  assert.equal(reads.at(-1), '2024-01.json');
});

test('an empty or failed listing leaves closed months unknown without hiding current spend', async () => {
  const s3 = store({});
  for (const list of [
    s3.list,
    async () => {
      throw new Error('S3 answered 403');
    },
  ]) {
    const out = text(page(await read({ ...s3, list }), now));
    assert.match(out, /Spent this month: \$7 /);
    assert.match(out, /## Closed months\nNot known: no closed month can be read/);
    assert.doesNotMatch(out, /403/);
  }
});
