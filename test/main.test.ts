import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import { MENU } from '../src/menu.ts';
import { render } from '../src/page.ts';

async function started(base: string) {
  const server = serve(() => {}, base);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('the menu holds the approved pages and nothing else (the Shipru vs Praxis page is temporary, by the owner on 12-25)', () => {
  assert.deepEqual(
    MENU.items.map((item) => item.title),
    [
      'Home',
      'Crucible',
      'Data',
      'Praxis',
      'Gen',
      'Router',
      'Shipru vs Praxis',
      'Plan',
      'Delivery',
      'Costs',
      'Platform',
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
