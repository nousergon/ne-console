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

function january(day: string, lines: object[] = []) {
  const at = new Date(`2027-01-${day}T12:00:00Z`);
  const rows = [{ line_id: 'total', billing_period: '2027-01', mtd_usd: null }, ...lines];
  return text(page({ ledger: { generated_utc: at.toISOString(), rows }, minutes: {} }, at));
}

const unavailable = { line_id: 'aws-subtotal', service: 'AWS (subtotal)', verdict: 'Spend unavailable' };
const subscription = { line_id: 'plan', verdict: 'Too early to tell' };

test('the first two days explain missing AWS figures without listing individual lines', () => {
  const headline =
    "[AMBER, not known] January's first AWS figures arrive on the 2nd or 3rd; until then this month's spend is not known.";
  for (const out of [
    january('01', [subscription]),
    january('02', [unavailable, subscription, { provider: 'aws', billing_period: '2026-12', mtd_usd: 7 }]),
  ]) {
    assert.equal(out.split('\n')[0], headline);
    assert.doesNotMatch(out, /Spend not known:/);
  }
});

test('late AWS figures give a reason and line states in words after day two', () => {
  for (const out of [january('03', [unavailable, subscription]), january('10', [subscription])]) {
    const headline = out.split('\n')[0] ?? '';
    assert.match(headline, /spend is not known because the AWS export has no figures for January/);
    assert.match(headline, /plan \(too early to tell\)/);
    assert.doesNotMatch(headline, /verdict|first AWS figures|"/);
  }
  assert.match(january('10', [unavailable]), /aws \(subtotal\) \(spend unavailable\)/);
});

test('a reported zero or a broken AWS row cannot be explained away as a late export', () => {
  for (const row of [
    { ...unavailable, mtd_usd: 0 },
    { ...unavailable, billing_period: 'broken' },
    { ...unavailable, verdict: undefined },
    { ...unavailable, verdict: 'Stale data' },
  ])
    assert.doesNotMatch(january('01', [unavailable, row]), /first AWS figures/);
});

test('missing spend without a budget cannot pass as nothing spent or leave the month green', () => {
  const generated_utc = now.toISOString();
  const total = { line_id: 'total', mtd_usd: 7, budget_usd: 20, forecast_usd: 10 };
  const plan = { line_id: 'plan', service: 'Plan', verdict: 'No budget' };
  const view = (mtd_usd: number | null) =>
    text(
      page(
        {
          ledger: { generated_utc, rows: [total, { ...plan, mtd_usd }] },
          health: { generated_utc, reconciliation: 'pass', aws_ledger_usd: 7, aws_reference_usd: 7, aws_gap_usd: 0 },
          minutesCheck: { generated_utc, status: 'ok', findings: [] },
          minutes: {
            generated_utc,
            window: { start: generated_utc },
            total_minutes: 1,
            projected_minutes: 2,
            daily_cap: 10,
            repositories: [],
            complete: true,
          },
        },
        now,
      ),
    );
  const absent = view(null);
  assert.match(absent, /^\[AMBER, not known\]/);
  assert.match(absent, /## Lines this month/);
  assert.match(absent, /Spend not known: Plan\./);
  assert.match(absent, /\| Plan \| – \| – \| – \| No budget \|/);
  assert.doesNotMatch(absent, /nothing spent|spends with no budget/);
  const zero = view(0);
  assert.match(zero, /^\[GREEN\]/);
  assert.match(zero, /nothing spent this month: Plan\./);
  assert.doesNotMatch(zero, /Spend not known|\| Plan \|/);
});

test('even an over-budget line with malformed spend follows measured lines', () => {
  const rows = [
    { line_id: 'total', mtd_usd: null },
    { line_id: 'extra', verdict: 'Going over', mtd_usd: '0' },
    { service: 'Plan', verdict: 'On track' },
    { service: 'Meter', verdict: 'On track', mtd_usd: 2 },
  ];
  const out = text(page({ ledger: { generated_utc: now.toISOString(), rows }, minutes: {} }, now));
  assert.match(out, /Spend not known: extra, Plan\./);
  assert.match(out, /\| Meter \| \$2 .*\n\| extra .*\| – .*\n\| Plan \| – /);
});
