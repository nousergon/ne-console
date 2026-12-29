import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { S3 } from '../src/s3.ts';
import { page, read } from '../src/wiki.ts';

const now = new Date('2026-12-24T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();

const snapshot = (pages: Record<string, string>[], extra: Record<string, unknown> = {}) => ({
  schema: 1,
  commit: 'abcdef1234567890',
  committed_at: recent,
  generated_at: recent,
  pages: pages.map((page) => ({
    name: 'Page',
    description: 'What it is.',
    updated: '2026-12-24',
    ...page,
  })),
  ...extra,
});
const verdictTone = (html: string) => /<p class="verdict" style="background:([^"]+)"/.exec(html)?.[1];

test('a script tag or javascript: link in a page is shown as text, never run or clickable', () => {
  const html = page(
    {
      snapshot: snapshot([
        {
          path: 'index.md',
          body: 'Hello <script>alert(1)</script> and [bad](javascript:alert(1)).',
        },
      ]),
    },
    now,
    { page: 'index.md' },
  );
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.match(html, /bad/);
});

test('a relative link resolves to the right ?page= in the snapshot', () => {
  const html = page(
    {
      snapshot: snapshot([
        { path: 'index.md', body: 'See [the guide](docs/guide.md).' },
        { path: 'docs/guide.md', body: 'Back [home](../index.md).' },
      ]),
    },
    now,
    { page: 'index.md' },
  );
  assert.match(html, /href="\?page=docs\/guide\.md"/);
  const nested = page(
    {
      snapshot: snapshot([
        { path: 'index.md', body: '' },
        { path: 'docs/guide.md', body: 'Back [home](../index.md).' },
      ]),
    },
    now,
    { page: 'docs/guide.md' },
  );
  assert.match(nested, /href="\?page=index\.md"/);
});

test('a new folder under experts appears as an agent with no code change', () => {
  const html = page(
    {
      snapshot: snapshot([
        { path: 'index.md', body: 'Shared.' },
        { path: 'experts/newteammate/index.md', name: 'New teammate', body: 'Their wiki.' },
      ]),
    },
    now,
  );
  assert.match(html, /\?agent=newteammate/);
  assert.match(html, /newteammate/);
  const agent = page(
    {
      snapshot: snapshot([{ path: 'experts/newteammate/index.md', name: 'New teammate', body: 'Their wiki.' }]),
    },
    now,
    { agent: 'newteammate' },
  );
  assert.match(agent, /Their wiki\./);
});

test('an old snapshot is marked out of date with its reason', () => {
  const html = page({ snapshot: snapshot([{ path: 'index.md', body: 'Shared.' }], { generated_at: old }) }, now);
  assert.equal(verdictTone(html), '#fde9c8');
  assert.match(html, /out of date/);
  assert.match(html, /generated/);
});

test('a missing, unreadable or newer-schema snapshot says the wiki is not known with the reason', async () => {
  const unreadable: S3 = {
    list: async () => [],
    get: async () => Promise.reject(new Error('missing')),
  };
  const missing = await read(unreadable);
  const missingHtml = page(missing, now);
  assert.match(missingHtml, /not known/i);
  assert.match(missingHtml, /could not be read/i);

  const newer: S3 = {
    list: async () => [],
    get: async () => JSON.stringify({ schema: 2, commit: 'abcdef1', generated_at: recent, pages: [] }),
  };
  const refused = await read(newer);
  assert.match(refused.problem ?? '', /schema 2/);
  assert.match(page(refused, now), /schema 2/);
});
