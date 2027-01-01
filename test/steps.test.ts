import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from '../src/shipru.ts';
import { steps } from '../src/steps.ts';
import { text } from '../src/text.ts';

const ended = '2026-12-28T18:00:00Z';
const now = new Date(ended);
const issue = {
  table: 'issue',
  item: 'a#1',
  stage: 'landed',
  ended,
  waiting_minutes: 120,
  writing_minutes: 8,
  checking_minutes: 3,
  reviewing_minutes: 4,
  merging_minutes: 0,
};

test('ten issues use Work percentiles and divide all time across the five steps', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...issue, item: `a#${i + 1}`, writing_minutes: i + 1 }));
  const report = text(steps(rows, now));
  assert.match(report, /10 issues/);
  assert.doesNotMatch(report, /Too few/);
  assert.match(report, /\| Writing \| 6 min \| 10 min \| 4\.2% \|/);
  assert.match(report, /\| Waiting \| 2\.0 h \| 2\.0 h \|/);
  const shares = [...report.matchAll(/([\d.]+)%/g)].map((match) => Number(match[1]));
  assert.equal(shares.length, 5);
  assert.ok(Math.abs(shares.reduce((a, b) => a + b) - 100) <= 0.25);
});

test('only landed issue rows in the last seven days count across retries', () => {
  const rows = [
    { ...issue, table: 'review' },
    { ...issue, stage: 'stopped' },
    { ...issue, ended: '2026-12-20T18:00:00Z' },
    { ...issue, ended: '2026-12-28T18:00:01Z' },
  ];
  assert.match(steps(rows, now), /No issue landed in the last 7 days\./);
  assert.match(steps([...rows, issue], now), /1 issue\. Too few to judge\./);
});

test('missing merging time excludes the named issue even from the writing median', () => {
  const incomplete = { ...issue, item: 'b#2', merging_minutes: undefined, writing_minutes: 90 };
  const report = text(steps([issue, incomplete], now));
  assert.match(report, /Left out 1 .*b#2/);
  assert.match(report, /\| Writing \| 8 min \| 8 min \|/);
});

test('stale records hide the time breakdown after Work in flight', () => {
  const render = (generated_utc: string) => page({ generated_utc, rows: [issue] }, 'board', '', now);
  assert.match(render(ended), /Work in flight<\/h2>board<h2>Where an issue's time goes/);
  assert.doesNotMatch(render('2026-12-28T16:00:00Z'), /Where an issue's time goes/);
});
