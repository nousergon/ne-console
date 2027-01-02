import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { serve } from '../src/main.ts';
import { page, read } from '../src/media.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';

const PREFIX = 'example/drills/';
const now = new Date('2028-02-01T12:00:00Z');
const drill = (number: number, more: object = {}) => ({
  number,
  title: `Drill number ${number}`,
  day: new Date(Date.UTC(2028, 0, number)).toISOString().slice(0, 10),
  markdown: `The text of ${number}.`,
  references: [],
  imported: false,
  ...more,
});

/** A bucket that holds these drills, and how often each key was read. */
function store(drills: Record<string, unknown>) {
  const reads: string[] = [];
  const files = new Map(
    Object.entries(drills).map(([name, one]) => [
      `${PREFIX}${name}.json`,
      typeof one === 'string' ? one : JSON.stringify(one),
    ]),
  );
  const s3: S3 = {
    list: async (prefix) =>
      [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key, modified: now })),
    get: async (key) => {
      reads.push(key);
      const body = files.get(key);
      if (body === undefined) throw new Error('missing');
      return body;
    },
  };
  return { s3, files, reads: () => reads.filter((key) => key.startsWith(PREFIX)).length };
}
const shown = async (s3: S3 | undefined, prefix?: string) => page(await read(s3, prefix), now);
const numbers = (html: string) => [...html.matchAll(/<summary>(\d+)\. /g)].map((one) => Number(one[1]));

test('a reviewed drill stays in the list, or the page reads every drill again', async () => {
  const { s3, files, reads } = store(
    Object.fromEntries(
      Array.from({ length: 53 }, (_, i) => [String(i + 1).padStart(3, '0'), drill(i + 1, { imported: i < 52 })]),
    ),
  );
  const [open = '', reviewed = ''] = (await shown(s3, PREFIX)).split('Reviewed: 52');
  assert.deepEqual(numbers(open), [53]);
  assert.deepEqual(
    numbers(reviewed),
    Array.from({ length: 52 }, (_, i) => 52 - i),
  );
  files.set(`${PREFIX}054.json`, JSON.stringify(drill(54)));
  assert.deepEqual(numbers((await shown(s3, PREFIX)).split('Reviewed: 52')[0] ?? ''), [54, 53]);
  assert.equal(reads(), 54);
});

test('the text of a drill runs as HTML, or its headings, links and code are shown as Markdown', async () => {
  const markdown = [
    'Design <script>alert(1)</script> now.',
    '',
    '## Trade-offs',
    '- one',
    '  - below [a book](https://example.com/book_(2))',
    '- [bad](javascript:alert(1))',
    '',
    '```',
    '## a comment',
    '```',
  ].join('\n');
  const references = [{ title: 'A paper', url: 'https://example.com/paper', note: 'ch. 2 & 3' }];
  const html = await shown(store({ '054': drill(54, { markdown, references }) }).s3, PREFIX);
  const article = /<article>(.*?)<\/article>(.*?)<\/div>/s.exec(html);
  const away = 'target="_blank" rel="noopener noreferrer"';
  assert.equal(
    article?.[1],
    '<p>Design &#60;script&#62;alert(1)&#60;/script&#62; now.</p><h4>Trade-offs</h4>' +
      `<ul><li>one<ul><li>below <a href="https://example.com/book_(2)" ${away}>a book</a></li></ul></li>` +
      '<li>[bad](javascript:alert(1))</li></ul><pre>\n## a comment</pre>',
  );
  assert.ok(
    article?.[2]?.includes(`2028-02-23 · <a href="https://example.com/paper" ${away}>A paper</a> (ch. 2 &#38; 3)`),
  );
});

test('a drill that is not as the job writes it is shown in part, in the wrong list or not at all', async () => {
  const reference = { title: 'A paper', url: 'https://example.com', note: '' };
  const wrong = [
    { number: 99 },
    { title: ' ' },
    { day: '2027-02-29' },
    { markdown: null },
    { imported: 'true' },
    { imported: undefined },
    { references: {} },
    { references: [null] },
    { references: [{ ...reference, url: 7 }] },
    { references: [{ ...reference, url: 'https://' }] },
    { references: [{ ...reference, url: 'https:example.com' }] },
    { references: [{ ...reference, url: 'http://example.com' }] },
    { references: [{ ...reference, note: 7 }] },
  ];
  const { s3 } = store({
    ...Object.fromEntries(wrong.map((more, i) => [`0${10 + i}`, drill(10 + i, more)])),
    '007': '{',
    '099': drill(99, { references: undefined }),
    notes: 'no drill',
  });
  const html = await shown(s3, PREFIX);
  assert.deepEqual(
    [...html.matchAll(/drill (\w+) could not be read/g)].map((one) => Number(one[1])),
    [...wrong.map((_, i) => 10 + i).reverse(), 7],
  );
  assert.deepEqual(numbers(html), [99]);
});

test('an older record of a drill hides the newer one', async () => {
  const { s3 } = store({
    '009': drill(9, { title: 'New', day: '2028-01-20' }),
    '9': drill(9, { title: 'Old', day: '2028-01-09' }),
  });
  const html = await shown(s3, PREFIX);
  assert.match(html, /9\. New/);
  assert.doesNotMatch(html, /9\. Old/);
});

test('without a setting, a drill or an answer the section says nothing, or the rest of the page goes', async () => {
  const { s3 } = store({});
  const broken = { ...s3, list: () => Promise.reject(new Error('down')) };
  for (const [html, says] of [
    [await shown(s3), /setting CONSOLE_DRILLS is missing/],
    [await shown(undefined), /setting CONSOLE_DRILLS is missing/],
    [await shown(undefined, PREFIX), /No records bucket is set, so the drills/],
    [await shown(s3, PREFIX), /No drill has been written yet\./],
    [await shown(broken, PREFIX), /The drills could not be read\./],
  ] as const) {
    assert.match(html, says);
    assert.match(html, /reading list (could not|cannot) be read\..*This week's five to watch/);
  }
});

test('the plain-text view holds the text of the drills', async () => {
  const references = [{ title: 'A paper', url: 'https://example.com/paper' }];
  const { s3 } = store({ 1: drill(1, { imported: true }), 2: drill(2, { references }) });
  assert.match(
    text(await shown(s3, PREFIX)),
    /^## Daily drills\n2\. Drill number 2\nReviewed: 1\n\[AMBER, not known\] The reading/,
  );
});

test('an open drill closes while it is read, because the page refreshes', async (t) => {
  const server = serve(() => {}, '', { sources: {}, s3: store({ 1: drill(1) }).s3, drills: PREFIX });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const html = await (await fetch(`http://127.0.0.1:${port}/p/media`)).text();
  assert.match(html, /<details id="drill-1">/);
  const opened: string[] = [];
  const own = { innerHTML: '', querySelectorAll: () => [{ id: 'drill-1' }] };
  let refresh = async () => {};
  runInNewContext(/<script>(.*)<\/script>/s.exec(html)?.[1] ?? '', {
    document: {
      getElementById: (id: string) =>
        id === 'own'
          ? own
          : { setAttribute: (name: string) => own.innerHTML === 'new' && opened.push(`${id} ${name}`) },
    },
    fetch: async () => new Response('new'),
    setInterval: (tick: typeof refresh) => {
      refresh = tick;
    },
  });
  await refresh();
  assert.deepEqual(opened, ['drill-1 open']);
});

/** A shell with the drills, a ticks file and a sign-in check that lets one writer in. */
async function ticking(t: { after: (fn: () => void) => void }, ticks?: string) {
  const folder = mkdtempSync(join(tmpdir(), 'ticks-'));
  const path = join(folder, 'drill-ticks.json');
  if (ticks !== undefined) writeFileSync(path, ticks);
  const authorize = async (_from: string | undefined, token: string | undefined) =>
    token === 'ok' ? { email: 'writer@example.com' } : { reason: token ? 'signature' : 'no_token' };
  const server = serve(() => {}, '', {
    sources: {},
    s3: store({ 53: drill(53), 12: drill(12, { imported: true }) }).s3,
    drills: PREFIX,
    ticks: path,
    podcast: { authorize } as never,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: string, token?: string) =>
    fetch(`${url}/own/media/drill`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        ...(token ? { 'cf-access-jwt-assertion': token } : {}),
      },
      body,
    });
  const saved = () => (existsSync(path) ? readFileSync(path, 'utf8') : undefined);
  return { url, post, saved };
}

test('a writer ticks a drill reviewed, and can take an imported drill back to the open list', async (t) => {
  const shell = await ticking(t);
  const ticked = await shell.post('number=53&reviewed=yes', 'ok');
  assert.equal(ticked.status, 303);
  assert.equal(JSON.parse(shell.saved() ?? '{}')['53']?.by, 'writer@example.com');
  const back = await shell.post('number=12&reviewed=no', 'ok');
  assert.equal(back.status, 303);
  const shown = text(await (await fetch(`${shell.url}/p/media`)).text());
  assert.match(shown, /^## Daily drills\n12\. Drill number 12\n/m);
  assert.match(shown, /Reviewed: 1\n/);
});

test('a tick without a sign-in, for no drill, or over a ticks file that cannot be read changes nothing', async (t) => {
  const shell = await ticking(t);
  const unsigned = await shell.post('number=53&reviewed=yes');
  assert.deepEqual([unsigned.status, await unsigned.text(), shell.saved()], [403, 'no_token', undefined]);
  const nothing = await shell.post('number=7&reviewed=yes', 'ok');
  assert.deepEqual([nothing.status, shell.saved()], [400, undefined]);
  const broken = await ticking(t, '{not json');
  const refused = await broken.post('number=53&reviewed=yes', 'ok');
  assert.deepEqual([refused.status, broken.saved()], [409, '{not json']);
  const shown = await (await fetch(`${broken.url}/p/media`)).text();
  assert.match(shown, /The ticks could not be read/);
  assert.doesNotMatch(shown, /<button>/);
});
