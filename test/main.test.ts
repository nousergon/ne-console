import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { MENU } from '../src/menu.ts';
import { render } from '../src/page.ts';
import { text, tiles } from '../src/text.ts';

async function started(base: string) {
  const server = serve(() => {}, base);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('the menu holds the approved pages and nothing else (Work and Shipru added by the owner on 12-26; Praxis and Shipru vs Praxis removed on 12-29)', () => {
  assert.deepEqual(
    MENU.items.map((item) => item.title),
    [
      'Home',
      'Crucible',
      'Data',
      'Shipru',
      'Gen',
      'Router',
      'Plan',
      'Work',
      'Delivery',
      'Back office',
      'Costs',
      'Platform',
      'Wiki',
      'Media',
    ],
  );
});

test('names cannot inject markup into the page', () => {
  const item = { slug: 'x', title: '<script>alert(1)</script>', group: 'Products' as const };
  const html = render({ items: [item] }, item);
  assert.doesNotMatch(html, /<script>alert/);
});

test('under a base path the menu links and the redirect keep the base', async () => {
  const { server, url } = await started('/next');
  const page = await (await fetch(`${url}/next/p/delivery`)).text();
  const root = await fetch(`${url}/next/`, { redirect: 'manual' });
  server.close();
  assert.match(page, /href="\/next\/p\/home"/);
  assert.equal(root.headers.get('location'), '/next/p/home');
});

test('a saved Now or Actions link lands on Home, which replaced them', async () => {
  const { server, url } = await started('/next');
  const moved = await fetch(`${url}/next/p/now`, { redirect: 'manual' });
  const home = await (await fetch(`${url}/next/p/home`)).text();
  server.close();
  assert.equal(moved.headers.get('location'), '/next/p/home');
  assert.match(home, /Waiting on you/);
  assert.match(home, /no record store configured/);
});

test('every page listed on /text answers, and every built page is listed, except the moved pages', async () => {
  const { server, url } = await started('');
  try {
    const listed = (await (await fetch(`${url}/text`)).text()).trim().split('\n');
    assert.deepEqual(
      listed,
      MENU.items.map((item) => item.slug),
    );
    for (const item of MENU.items) {
      const response = await fetch(`${url}/text/${item.slug}`);
      const body = await response.text();
      assert.equal(response.status, 200, item.slug);
      assert.ok(body.startsWith(`# ${item.title}\n`), item.slug);
    }
  } finally {
    server.close();
  }
  // A page added to OWN but not the menu is never read, and a menu entry without a builder answers 404. OWN is not
  // exported, so read its builders from the source. The moved pages (now, actions) land on Home.
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const own = source.slice(source.indexOf('const OWN'), source.indexOf('\n};', source.indexOf('const OWN')));
  const builders = [...own.matchAll(/^ {2}(['"]?)([a-z0-9-]+)\1: async/gm)].map((match) => match[2] ?? '');
  const moved = new Set(['now', 'actions']);
  assert.deepEqual(builders.filter((slug) => !moved.has(slug)).sort(), MENU.items.map((item) => item.slug).sort());
});

test('a page read as text keeps its colours in words and its record text, and runs nothing', () => {
  const out = text(
    '<p class="verdict" style="background:#fdd8d8">2 &#60;b&#62;bad&#60;/b&#62; things.</p><script>x()</script>' +
      '<div class="tiles"><div class="tile" style="background:#fde9c8"><b>–</b><span>Spend</span><small>not read</small></div></div>' +
      '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td style="background:#d7f5dd">ok | fine</td></tr></tbody></table>',
  );
  assert.match(out, /^\[RED\] 2 <b>bad<\/b> things\./);
  assert.match(out, /- Spend: – \(not read\) \[AMBER, not known\]/);
  assert.match(out, /\| ok \/ fine \[GREEN\] \|/);
  assert.doesNotMatch(out, /x\(\)/);
});

test('tile data keeps punctuation and decodes entities without folding notes into values or changing the text', () => {
  const page =
    '<div class="tiles"><div class="tile" style="background:#d7f5dd"><b>ready (now)</b><span>Units &#38; checks:</span><small>of (3)</small></div></div>' +
    '<h2>Other figures</h2><div class="tiles"><div class="tile" style="background:#f3f4f6"><b>[&#60;3]</b><span>Count</span></div></div>';
  assert.deepEqual(tiles(page), [
    { label: 'Units & checks:', value: 'ready (now)' },
    { label: 'Count', value: '[<3]' },
  ]);
  assert.equal(
    text(page),
    '- Units & checks:: ready (now) (of (3)) [GREEN]\n\n## Other figures\n- Count: [<3] [GREY]\n',
  );
});

test('a tile missing its value does not report an empty figure', () => {
  assert.throws(() => tiles('<div class="tile"><span>Count</span></div>'));
});

test('the tile route under the base serves uncached JSON and distinguishes a tileless page from an unknown slug', async () => {
  const { server, url } = await started('/next');
  try {
    const platform = await fetch(`${url}/next/tiles/platform`);
    assert.equal(platform.status, 200);
    assert.equal(platform.headers.get('content-type'), 'application/json');
    assert.equal(platform.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await platform.json(), [
      { label: 'Units failed', value: '–' },
      { label: 'Disk used', value: '–' },
      { label: 'CPU used by services', value: '–' },
      { label: 'Memory held by services', value: '–' },
      { label: 'Alert delivery', value: 'not known' },
    ]);
    const wiki = await fetch(`${url}/next/tiles/wiki`);
    assert.equal(wiki.status, 200);
    assert.deepEqual(await wiki.json(), []);
    assert.equal((await fetch(`${url}/next/tiles/not-a-page`)).status, 404);
  } finally {
    server.close();
  }
});
