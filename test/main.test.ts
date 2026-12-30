import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { OWN, serve } from '../src/main.ts';
import { MENU } from '../src/menu.ts';
import { render } from '../src/page.ts';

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
      'Neo',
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

test('the text index lists every built page under the base path, and each text view answers', async () => {
  const { server, url } = await started('/next');
  try {
    const listed = (await (await fetch(`${url}/next/text`)).text()).trim().split('\n');
    assert.deepEqual(
      listed,
      MENU.items.map((item) => item.slug),
    );
    for (const item of MENU.items) {
      const response = await fetch(`${url}/next/text/${item.slug}`);
      const body = await response.text();
      assert.equal(response.status, 200, item.slug);
      assert.ok(body.startsWith(`# ${item.title}\n`), item.slug);
    }
  } finally {
    server.close();
  }
  assert.deepEqual(Object.keys(OWN).sort(), MENU.items.map((item) => item.slug).sort());
});

test('the Neo menu link opens its agent page under the base path', async () => {
  const { server, url } = await started('/next');
  try {
    const response = await fetch(`${url}/next/p/neo`);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /href="\/next\/p\/neo"/);
    assert.match(body, /Neo's checks/);
    assert.match(body, /neo_deploy<\/td>.*Its record is missing or late/);
  } finally {
    server.close();
  }
});

test('a page read as text keeps its colours in words and its record text, and runs nothing', async () => {
  const { text } = await import('../src/text.ts');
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
