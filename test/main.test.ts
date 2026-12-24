import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { serve } from '../src/main.ts';
import type { Fetch } from '../src/menu.ts';
import { menu } from '../src/menu.ts';
import { render } from '../src/page.ts';

const productAnswer = (names: unknown[]) => ({ results: { A: { frames: [{ data: { values: [names] } }] } } });
const fake =
  (products: unknown, org: unknown): Fetch =>
  async (path) => {
    const value = path.startsWith('/api/ds/query') ? products : org;
    if (value instanceof Error) throw value;
    return value;
  };

test('a new product in the registry appears in the menu with no page code', async () => {
  const found = await menu(fake(productAnswer(['Praxis', 'Data Collector']), [{ title: 'Code', uid: 'code' }]));
  assert.deepEqual(
    found.items.map((item) => [item.slug, item.group, item.path]),
    [
      ['home', '', ''],
      ['praxis', 'Products', '/d/product?var-product=Praxis'],
      ['data-collector', 'Products', '/d/product?var-product=Data%20Collector'],
      ['code', 'Organisation', '/d/code'],
    ],
  );
  assert.deepEqual(found.problems, []);
});

test('a saved product link names an unreadable product list, never a bare not found', async () => {
  const server = serve(
    'http://unused',
    () => {},
    () => fake(new Error('down'), [{ title: 'Code', uid: 'code' }]),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const answer = await fetch(`http://127.0.0.1:${port}/p/praxis`);
  const page = await answer.text();
  server.close();
  assert.equal(answer.status, 503);
  assert.match(page, /product list could not be read/);
  assert.match(page, /href="\/p\/code"/);
});

test('names from the registry cannot inject markup into the page', () => {
  const item = {
    slug: 'x',
    title: '<script>alert(1)</script>',
    group: 'Products' as const,
    path: '/d/product?var-product=%3C',
  };
  const html = render({ items: [item], problems: [] }, item);
  assert.doesNotMatch(html, /<script>alert/);
});

test('the viewer identity header reaches Grafana unchanged', async () => {
  const seen: (string | undefined)[] = [];
  const server = serve(
    'http://unused',
    () => {},
    (request) => {
      const identity = request.headers['cf-access-jwt-assertion'];
      seen.push(typeof identity === 'string' ? identity : undefined);
      return fake(productAnswer(['Praxis']), []);
    },
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const answer = await fetch(`http://127.0.0.1:${port}/p/praxis`, { headers: { 'cf-access-jwt-assertion': 'token' } });
  server.close();
  assert.equal(answer.status, 200);
  assert.deepEqual(seen, ['token']);
});

test('under a base path the menu links, the frame and the redirect keep the base', async () => {
  const server = serve(
    'http://unused',
    () => {},
    () => fake(productAnswer(['Praxis']), []),
    '/next',
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const page = await (await fetch(`http://127.0.0.1:${port}/next/p/praxis`)).text();
  const root = await fetch(`http://127.0.0.1:${port}/next/`, { redirect: 'manual' });
  server.close();
  assert.match(page, /href="\/next\/p\/home"/);
  assert.match(page, /src="\/next\/grafana\/d\/product\?/);
  assert.equal(root.headers.get('location'), '/next/p/home');
});

test('a saved Now or Actions link lands on Home, which replaced them', async () => {
  const server = serve(
    'http://unused',
    () => {},
    () => fake(productAnswer([]), []),
    '/next',
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const moved = await fetch(`http://127.0.0.1:${port}/next/p/now`, { redirect: 'manual' });
  const home = await (await fetch(`http://127.0.0.1:${port}/next/p/home`)).text();
  server.close();
  assert.equal(moved.headers.get('location'), '/next/p/home');
  assert.match(home, /Waiting on you/);
  assert.match(home, /no record store configured/);
});
