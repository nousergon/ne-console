import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '../src/record.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';
import { page, read } from '../src/wiki.ts';

const now = new Date('2026-12-24T18:00:00Z');
const recent = new Date(now.getTime() - 600_000).toISOString();
const old = new Date(now.getTime() - 4 * 3_600_000).toISOString();

type TestPage = { path: string; name?: string; description?: string; updated?: string; body?: string };
const snapshot = (pages: TestPage[], extra: Record<string, unknown> = {}) => ({
  schema: 1,
  commit: 'abcdef1234567890',
  committed_at: recent,
  generated_at: recent,
  pages: pages.map((one) => ({
    name: 'Page',
    description: 'What it is.',
    updated: '2026-12-24',
    ...one,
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
  const found = {
    snapshot: snapshot([
      { path: 'docs/a b.md', body: 'Back [home](../index.md).' },
      { path: 'index.md', body: 'See [the guide](docs/a%20b.md#intro) and [broken](bad%.md).' },
    ]),
  };
  const html = page(found, now, { page: 'index.md' });
  assert.match(html, /href="\?page=docs\/a%20b\.md"/);
  assert.doesNotMatch(html, /href="[^"]*bad/);
  assert.match(page(found, now, { page: 'docs/a b.md' }), /href="\?page=index\.md"/);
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
  assert.match(html, /it was written/);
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
  assert.match(refused.problem ?? '', /unsupported schema/);
  assert.match(page(refused, now), /unsupported schema/);
});

test('a partial snapshot cannot hide a broken page behind a valid index', () => {
  const good = snapshot([{ path: 'index.md', body: 'Visible index' }]);
  for (const broken of [
    { ...good, committed_at: undefined },
    { ...good, generated_at: 'invalid' },
    { ...good, pages: [...good.pages, null] },
    snapshot([{ path: 'index.md' }]),
    snapshot([{ path: 'index.md', body: 'Visible index', description: '' }]),
  ]) {
    const html = page({ snapshot: broken as Json }, now);
    assert.equal(verdictTone(html), '#fde9c8');
    assert.match(html, /not known/);
    assert.doesNotMatch(html, /Visible index/);
  }
});

test('duplicate paths cannot give an agent two different index pages', () => {
  const path = 'experts/x/index.md';
  const found = {
    snapshot: snapshot([
      { path, body: 'First' },
      { path, body: 'Second' },
    ]),
  };
  for (const view of [{ agent: 'x' }, { page: path }]) {
    const html = page(found, now, view);
    assert.match(html, /duplicate/);
    assert.doesNotMatch(html, /First|Second/);
  }
});

test('a malformed schema cannot expose rejected data in either view', async () => {
  for (const schema of [{ private: 'rejected' }, 987654321]) {
    const found = await read({
      list: async () => [],
      get: async () => JSON.stringify({ schema }),
    });
    const html = page(found, now);
    assert.match(html, /schema/);
    assert.doesNotMatch(html + text(html), /rejected|987654321/);
  }
});

test('an agent without an index opens the first snapshot page and keeps same-named pages distinguishable in text', () => {
  const found = {
    snapshot: snapshot([
      { path: 'experts/x/Z.md', body: 'First body' },
      { path: 'experts/x/a.md', body: 'Second body' },
    ]),
  };
  const agent = text(page(found, now, { agent: 'x' }));
  assert.match(agent, /First body/);
  assert.doesNotMatch(agent, /Second body/);
  assert.match(agent, /Page \(\?page=experts\/x\/Z\.md\)/);
  assert.match(agent, /Page \(\?page=experts\/x\/a\.md\)/);
});

test('emphasis cannot strip underscores from check names', () => {
  const html = page(
    { snapshot: snapshot([{ path: 'index.md', body: 'gen_state_backup and _gen_state_backup_' }]) },
    now,
  );
  assert.match(html, /gen_state_backup and <em>gen_state_backup<\/em>/);
  assert.match(text(html), /gen_state_backup and gen_state_backup/);
});

test('a comment cannot swallow the next command in a text code block', () => {
  const code = '# comment\n  echo "<ok>"';
  const found = { snapshot: snapshot([{ path: 'index.md', body: `~~~sh\n${code}\n~~~` }]) };
  assert.ok(text(page(found, now)).includes(code));
});

test('markdown lists keep wrapped items, blank lines, start numbers and nested lists, and a closing hash needs a space', () => {
  const body = [
    '## Notes on C#',
    '',
    '- first line',
    '  continued with [guide](docs/a.md) and **bold**',
    '',
    '- second',
    '',
    '3. third',
    '',
    '4. fourth',
    '',
    'Next:',
    '',
    '1. one',
    '   - sub a',
    '   - sub b',
    '2. two',
  ].join('\n');
  const rendered = page(
    {
      snapshot: snapshot([
        { path: 'index.md', body },
        { path: 'docs/a.md', body: 'Guide.' },
      ]),
    },
    now,
    { page: 'index.md' },
  );
  assert.match(rendered, /<h2>Notes on C#<\/h2>/);
  assert.match(
    rendered,
    /<li>first line continued with <a href="\?page=docs\/a\.md">guide<\/a> and <strong>bold<\/strong><\/li>/,
  );
  assert.match(rendered, /<ol start="3"><li>third<\/li><li>fourth<\/li><\/ol>/);
  assert.match(rendered, /<ol><li>one<ul><li>sub a<\/li><li>sub b<\/li><\/ul><\/li><li>two<\/li><\/ol>/);
});

test('markdown emphasis leaves globs and identifiers alone, and renders links inside labels', () => {
  const body = [
    '*.ts and *.md; a * b * c; 2*3*4; ops/*/x ... ops/*/y; __init__.py; `*code*`',
    '',
    '*around `*` code*',
    '',
    '[a [b] c](index.md) and [**bold** `code`](https://example.com) and [*plain*](javascript:x)',
  ].join('\n');
  const rendered = page({ snapshot: snapshot([{ path: 'index.md', body }]) }, now, { page: 'index.md' });
  assert.match(rendered, /\.ts and \*\.md; a \* b \* c; 2\*3\*4; ops\/\*\/x \.\.\. ops\/\*\/y; __init__\.py;/);
  assert.match(rendered, /<code>\*code\*<\/code>/);
  assert.match(rendered, /<em>around <code>\*<\/code> code<\/em>/);
  assert.match(rendered, /<a href="\?page=index\.md">a \[b\] c<\/a>/);
  assert.match(
    rendered,
    /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer"><strong>bold<\/strong> <code>code<\/code><\/a>/,
  );
  assert.match(rendered, /<em>plain<\/em>/);
  assert.doesNotMatch(rendered, /href="javascript:/);
});
