import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { serve } from '../src/main.ts';
import type { S3 } from '../src/s3.ts';
import { SNAPSHOT } from '../src/wiki.ts';

const entry = (path: string, name: string, body: string) => ({
  path,
  name,
  body,
  description: 'A short description',
  updated: '2026-12-24',
});
const snapshot = (pages = [entry('index.md', 'Welcome', 'The shared index')]) => ({
  schema: 1,
  commit: '123abcd4567890abcdef1234567890abcdef1234',
  committed_at: '2026-12-24T18:00:00+00:00',
  generated_at: new Date(Date.now() - 60_000).toISOString(),
  pages,
});

function start(t: TestContext, record?: string) {
  const reads: string[] = [];
  const s3: S3 = {
    list: async (prefix) => {
      reads.push(prefix);
      return [];
    },
    get: async (key) => {
      reads.push(key);
      if (key !== SNAPSHOT || record === undefined) throw new Error('NoSuchKey');
      return record;
    },
  };
  const server = serve(() => {}, '/next', { s3, sources: {} });
  t.after(() => assert.deepEqual(reads, [SNAPSHOT]));
  return (path: string): Promise<string> =>
    new Promise((resolve, reject) => {
      let status = 0;
      server.emit(
        'request',
        { url: `/next${path}` },
        {
          writeHead(code: number) {
            status = code;
            return this;
          },
          end(body: string) {
            if (status === 200) resolve(body);
            else reject(new Error(`Wiki returned ${status}`));
          },
        },
      );
    });
}

test('a script tag and a javascript link in the wiki body cannot become markup', async (t) => {
  const body = '<script>alert(1)</script>\n[click](javascript:alert(2))';
  const get = start(t, JSON.stringify(snapshot([entry('index.md', 'Welcome', body)])));
  const html = await get('/p/wiki?page=index.md');
  assert.match(html, /pre\{white-space:pre-wrap/);
  assert.deepEqual(
    [...html.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map((match) => match[1]),
    ['\n&#60;script&#62;alert(1)&#60;/script&#62;\n[click](javascript:alert(2))'],
  );
});

test('the text view does not collapse spacing or change characters in the wiki body', async (t) => {
  const body = '\n\t  Café & &#60; <script> «hello»\r\n\n  last line  \t';
  const get = start(t, JSON.stringify(snapshot([entry('index.md', 'Welcome', body)])));
  const text = await get('/text/wiki?page=index.md');
  assert.equal(text.split('## Welcome\n')[1], body);
});

test('unknown wiki query values do not leak into the HTML or its refresh script', async (t) => {
  const get = start(t, JSON.stringify(snapshot()));
  const page = await get('/p/wiki?page=unknown-page-token&extra=unknown-extra-token');
  assert.match(page, /The page is not in the snapshot\./);
  assert.doesNotMatch(page, /unknown-(page|extra)-token/);
  assert.match(page, /\/next\/own\/wiki\?page=/);
  const agent = await get('/p/wiki?agent=unknown-agent-token');
  assert.match(agent, /The agent is not in the snapshot\./);
  assert.doesNotMatch(agent, /unknown-agent-token/);
});

test('the shared index does not list each page twice in HTML or text', async (t) => {
  const index = entry('index.md', 'Welcome', '');
  const pages = [index, ...Array.from({ length: 12 }, (_, i) => entry(`${i}.md`, `Page ${i}`, ''))];
  index.body = pages.map(({ name, description }) => `- ${name} — ${description}`).join('\n');
  const get = start(t, JSON.stringify(snapshot(pages)));
  const html = await get('/p/wiki');
  assert.doesNotMatch(html, /<pre>/);
  assert.equal(html.match(/<li><a href="\?page=/g)?.length, 13);
  const text = await get('/text/wiki');
  assert.deepEqual(
    text.match(/^- .*$/gm),
    pages.map(({ name, path, description, updated }) => `- ${name} (${path}) — ${description} — Updated ${updated}`),
  );
});

test('a snapshot without the shared index cannot look complete', async (t) => {
  const get = start(t, JSON.stringify(snapshot([entry('notes.md', 'Notes', '')])));
  assert.match(await get('/text/wiki'), /The wiki is not known: the snapshot has no shared index\./);
});

test('a new experts folder is not omitted from the wiki or counted once per page', async (t) => {
  const get = start(
    t,
    JSON.stringify(
      snapshot([
        entry('experts/new teammate/a.md', 'Agent notes', 'Other content'),
        entry('experts/new teammate/index.md', 'Agent index', 'Agent opening'),
        entry('experts/solo/notes.md', 'Solo notes', 'No agent index'),
        entry('index.md', 'Welcome', 'Shared opening'),
        entry('notes.md', 'Shared notes', 'Shared content'),
      ]),
    ),
  );
  const shared = await get('/p/wiki');
  assert.match(shared, /href="\?page=index.md">Welcome/);
  assert.match(shared, /href="\?page=notes.md">Shared notes/);
  assert.doesNotMatch(shared, /Agent notes|Agent opening/);
  assert.equal(shared.match(/href="\?agent=new\+teammate">new teammate/g)?.length, 1);
  const agent = await get('/p/wiki?agent=new+teammate');
  assert.match(agent, /<pre>\nAgent opening<\/pre>/);
  assert.match(
    agent,
    /href="\?page=experts%2Fnew\+teammate%2Fa.md">Agent notes<\/a> .*A short description — Updated 2026-12-24/,
  );
  const plain = await get('/text/wiki?agent=new+teammate');
  assert.match(plain, /Agent opening[\s\S]*Agent notes/);
  const refreshed = await get('/own/wiki?page=experts%2Fnew+teammate%2Fa.md');
  assert.match(refreshed, /<pre>\nOther content<\/pre>/);
  const withoutIndex = await get('/p/wiki?agent=solo');
  assert.match(withoutIndex, /<pre>\nNo agent index<\/pre>/);
  assert.match(await get('/text'), /^wiki$/m);
});

test('an old wiki snapshot is marked out of date even when the pages can be read', async (t) => {
  const generated_at = new Date(Date.now() - 4 * 3_600_000).toISOString();
  const get = start(t, JSON.stringify({ ...snapshot(), generated_at }));
  assert.match(
    await get('/p/wiki'),
    /background:#fde9c8">Snapshot of 123abcd made .*4 h ago\. Out of date: .*older than 3 hours\./,
  );
});

test('a future-dated wiki snapshot cannot look current', async (t) => {
  const generated_at = new Date(Date.now() + 60_000).toISOString();
  const get = start(t, JSON.stringify({ ...snapshot(), generated_at }));
  assert.match(
    await get('/text/wiki'),
    /\[AMBER, not known\] Snapshot of 123abcd made .*Out of date: .*in the future\./,
  );
});

test('an unsupported wiki schema is refused without exposing its value', async (t) => {
  const get = start(t, JSON.stringify({ ...snapshot(), schema: 'unknown-schema-token' }));
  const html = await get('/p/wiki');
  assert.match(html, /The wiki is not known: unsupported snapshot schema\./);
  assert.doesNotMatch(html, /unknown-schema-token|<pre>/);
});

test('a partial wiki snapshot does not silently drop its invalid page', async (t) => {
  const found = snapshot([entry('index.md', 'Welcome', 'The shared index'), entry('notes.md', 'Notes', '')]);
  const get = start(t, JSON.stringify({ ...found, pages: [found.pages[0], { ...found.pages[1], body: null }] }));
  const html = await get('/p/wiki');
  assert.match(html, /The wiki is not known: the snapshot has an invalid or duplicate page\./);
  assert.doesNotMatch(html, /<pre>/);
});

test('a failed S3 read is not presented as an empty wiki', async (t) => {
  const get = start(t);
  const html = await get('/p/wiki');
  assert.match(html, /The wiki is not known: the snapshot could not be read\./);
  assert.doesNotMatch(html, /NoSuchKey|Shared pages/);
});
