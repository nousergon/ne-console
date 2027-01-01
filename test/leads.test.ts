import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENTS, page, read } from '../src/gen.ts';
import { leads } from '../src/leads.ts';
import { text } from '../src/text.ts';
import { GEN_LEADS } from '../src/work.ts';

const now = new Date('2026-12-24T18:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const track = 'sample/plans#9';
const run = {
  table: 'lead_run',
  track,
  taken: ago(3),
  ended: ago(2.5),
  planned: [track, 'sample/app#1'],
  summary: 'First',
};
const shown = (rows: object[]) => leads({ generated_utc: ago(0), rows }, now);

test('Gen counts distinct issues per track and puts the newest failure first in the text view', async () => {
  const rows = [
    { ...run, fire: 'a' },
    { ...run, fire: 'b', taken: ago(1), ended: ago(0), reason: 'timed out', summary: 'hidden' },
    { ...run, fire: 'c', track: 'sample/plans#8', taken: ago(2), ended: ago(1), planned: [], summary: 'Second' },
  ];
  const store = {
    list: async () => [],
    async get(key: string) {
      if (key !== GEN_LEADS) throw new Error('missing');
      return JSON.stringify({ generated_utc: ago(0), rows });
    },
  };
  const gen = AGENTS[0];
  const result = page(gen, await read(store, gen), '', now, '<p>Work</p>');
  assert.match(result, /href="https:\/\/github.com\/sample\/app\/issues\/1"/);
  assert.doesNotMatch(result, /plans\/issues|hidden/);
  const plain = text(result);
  assert.match(plain, /work in flight.*What the leads did, last 24 hours/s);
  assert.match(plain, /plans#9 · Runs: 2 · Failed: 1 · Distinct issues: 1/);
  assert.match(plain, /plans#8 · Runs: 1 · Failed: 0 · Distinct issues: 0/);
  assert.match(plain, /9:00 AM PT.*failed: timed out.*Second.*7:00 AM PT.*30.*First/s);
});

test('Neo neither reads nor shows the lead record', async () => {
  const neo = AGENTS[1];
  const keys: string[] = [];
  const found = await read(
    {
      list: async () => [],
      async get(key: string) {
        keys.push(key);
        throw new Error('missing');
      },
    },
    neo,
  );
  assert.ok(!keys.includes(GEN_LEADS));
  assert.doesNotMatch(page(neo, found, '', now), /What the leads did/);
});

test('a run started 25 hours ago stays out even if it ended today', () => {
  const result = shown([
    { ...run, taken: ago(25) },
    { ...run, taken: ago(-1) },
    { ...run, table: 'other' },
  ]);
  assert.match(result, /No lead ran in the last 24 hours\./);
  assert.doesNotMatch(result, /First/);
});

test('record markup is escaped and partial issue names cannot make links', () => {
  const result = shown([
    { ...run, summary: '<script>', planned: ['<bad>', 'app#1', 'sample/app#2:target', 'sample/..#1'] },
  ]);
  assert.match(result, /&#60;script&#62;/);
  assert.match(result, /&#60;bad&#62;, app#1, sample\/app#2:target/);
  assert.doesNotMatch(result, /<a |<script>/);
});

test('a partial plan cannot turn an incomplete issue count into zero', () => {
  const result = shown([
    { ...run, planned: [null] },
    { ...run, track: 'sample/plans#8', planned: null },
  ]);
  assert.equal(result.match(/Distinct issues: not known/g)?.length, 2);
  assert.equal(result.match(/<td>not known<\/td>/g)?.length, 2);
});

test('a stale record cannot say no lead ran', () => {
  const result = leads({ generated_utc: ago(2), rows: [] }, now);
  assert.match(result, /What the leads did is not known\. The Gen lead record is out of date/);
  assert.doesNotMatch(result, /No lead ran/);
});

test('an unreadable reason cannot count as zero failures or show a success summary', () => {
  const result = shown([{ ...run, reason: { message: 'bad' } }]);
  assert.match(result, /Failed: not known/);
  assert.doesNotMatch(result, /First|bad/);
});

test('impossible end times cannot displace a completed run or show its summary', () => {
  const result = shown([
    { ...run, fire: 'same', ended: ago(4), summary: 'before start' },
    { ...run, fire: 'same' },
    { ...run, ended: ago(-1), summary: 'future' },
  ]);
  assert.match(result, /First.*not known/);
  assert.doesNotMatch(result, /before start|future/);
});

test('an unfinished copy cannot replace a finished fire or hide unreadable rows', () => {
  const open = { ...run, ended: null };
  const result = shown([
    { ...run, fire: 'same' },
    { ...open, fire: 'same' },
    open,
    { ...run, taken: 'bad' },
    { ...run, track: null },
  ]);
  assert.match(result, /unreadable table, start or track: 2/);
  assert.match(result, /Runs: 2/);
  assert.match(result, /First.*running/);
});

test('the forty-row limit leaves older runs in the totals', () => {
  const result = shown(
    Array.from({ length: 42 }, (_, i) => ({ ...run, fire: String(i), taken: ago(24 - i / 2), summary: `run-${i}.` })),
  );
  assert.match(result, /Runs: 42/);
  assert.equal(result.match(/run-\d+\./g)?.length, 40);
  assert.match(result, /run-41\..*run-2\..*Older runs left out: 2/);
});
