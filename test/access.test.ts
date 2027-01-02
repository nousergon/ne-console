import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { type IncomingMessage, request } from 'node:http';
import { duplexPair } from 'node:stream';
import { text } from 'node:stream/consumers';
import { type TestContext, test } from 'node:test';
import { access } from '../src/access.ts';
import { serve } from '../src/main.ts';
import { config } from '../src/morningsignal.ts';
import { bucket, type S3 } from '../src/s3.ts';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'one';
const origin = 'https://console.invalid';
const email = 'writer@example.invalid';
const env = {
  CONSOLE_ACCESS_TEAM: 'team.invalid',
  CONSOLE_ACCESS_AUD: 'console',
  CONSOLE_WRITERS: `another@example.invalid, ${email}`,
  CONSOLE_ORIGIN: origin,
  CONSOLE_PODCAST_BUCKET: 'fixture',
  CONSOLE_PODCAST_REGION: 'test',
  CONSOLE_MODEL_LIST: 'models',
  CONSOLE_PODCAST_FEED: 'data:text/plain,',
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(overrides = {}, alg = 'RS256') {
  const claims = { aud: ['console'], email, exp: Date.now() / 1000 + 300, ...overrides };
  const input = `${encode({ alg, kid })}.${encode(claims)}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

function certificates(t: TestContext) {
  const request = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== 'https://team.invalid/cdn-cgi/access/certs') return request(url, init);
    calls++;
    return Response.json({ keys: [{ kid, ...publicKey.export({ format: 'jwk' }) }] });
  });
  return () => calls;
}

test('Access keys expire after one hour and a failed refresh cannot authorize with old keys', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const calls = certificates(t);
  const check = access(env).authorize;
  assert.ok(check);
  await Promise.all([check(origin, token()), check(origin, token())]);
  assert.equal(calls(), 1);
  t.mock.timers.tick(3_600_000);
  const fail = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  assert.deepEqual(await check(origin, token()), { reason: 'keys_unavailable' });
  fail.mock.restore();
  assert.deepEqual(await check(origin, token({ aud: 'console' })), { email });
  assert.equal(calls(), 2);
});

test('a key service that is down or answers nonsense reads as a bad token', async (t) => {
  for (const answer of [
    () => new Response('', { status: 500 }),
    () => new Response('<html>'),
    () => Response.json({ keys: [] }),
    () => Promise.reject(new Error('private')),
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => answer());
    assert.deepEqual(await access(env).authorize?.(origin, token()), { reason: 'keys_unavailable' });
    assert.deepEqual(await access(env).authorize?.(origin, 'a.b'), { reason: 'invalid_token' });
    mock.mock.restore();
  }
});

test('a writer is refused because an email is written in another case', async (t) => {
  certificates(t);
  const named = { ...env, CONSOLE_WRITERS: 'A.Person@Example.invalid' };
  for (const email of ['a.person@example.invalid', 'A.PERSON@example.invalid']) {
    assert.deepEqual(await access(named).authorize?.(origin, token({ email })), { email });
  }
  assert.deepEqual(await access(named).authorize?.(origin, token()), { reason: 'not_allowed' });
});

test('a wrong setting turns the forms off and nobody is told which one', async (t) => {
  const wrong = {
    CONSOLE_ACCESS_TEAM: ['https://team.invalid', 'team.invalid/'],
    CONSOLE_ORIGIN: [`${origin}/`, `${origin}/next`, 'console.invalid', 'null'],
    CONSOLE_WRITERS: [' , '],
  };
  for (const [setting, values] of Object.entries(wrong)) {
    for (const value of values) {
      const found = config({ ...env, [setting]: value });
      assert.deepEqual([found.invalid, found.authorize], [[setting], undefined], value);
    }
  }
  const { page, events, post } = start(t, '', { CONSOLE_ORIGIN: `${origin}/` });
  assert.deepEqual(events, [{ event: 'setting_invalid', setting: 'CONSOLE_ORIGIN' }]);
  const html = await page();
  assert.match(html, /CONSOLE_ORIGIN is not valid/);
  assert.doesNotMatch(html, /<form|console\.invalid/);
  assert.equal((await post()).text, 'config');
});

function start(t: TestContext, base = '', settings: NodeJS.ProcessEnv = {}) {
  certificates(t);
  const events: unknown[] = [];
  const puts: string[] = [];
  const models = [
    { id: 'other', display_name: 'Other', description: 'another' },
    { id: 'gpt-sol', display_name: 'GPT Sol', description: 'subscription' },
    { id: 'hidden' },
  ];
  const state = { read_at: new Date().toISOString(), models };
  const s3: S3 = { list: async () => [], get: async () => JSON.stringify(state) };
  const podcast = config({ ...env, ...settings });
  podcast.store = {
    list: async () => [],
    async get(key) {
      if (key === 'schedule/model.json' && puts.length) return puts[puts.length - 1] as string;
      if (key === 'ops/llm_model.json') return JSON.stringify({ model: 'other', by: 'owner', at: state.read_at });
      throw new Error('S3 answered 404');
    },
    async put(key, body) {
      assert.equal(key, 'schedule/model.json');
      puts.push(body);
    },
  };
  const server = serve((event, fields) => events.push({ event, ...fields }), base, { sources: {}, podcast, s3 });
  // Run both HTTP parsers in memory without binding a port.
  async function send(path: string, body?: string, headers?: Record<string, string>) {
    const [client, socket] = duplexPair();
    server.emit('connection', socket);
    const req = request({
      path: base + path,
      method: body === undefined ? 'GET' : 'POST',
      headers,
      createConnection: () => client,
    });
    req.end(body);
    const [res] = (await once(req, 'response')) as [IncomingMessage];
    return { status: res.statusCode, location: res.headers.location, text: await text(res) };
  }
  const page = async () => (await send('/p/morning-signal')).text;
  const post = (body = 'model=gpt-sol', jwt = token(), from = origin, path = '/own/morning-signal/model') =>
    send(path, body, {
      'content-type': 'application/x-www-form-urlencoded',
      ...(from && { origin: from }),
      ...(jwt && { 'Cf-Access-Jwt-Assertion': jwt }),
    });
  return { page, post, events, puts, state, podcast, send, s3 };
}

test('missing write configuration leaves the model list readable and disables POST', async (t) => {
  const { page, post, podcast, puts, send } = start(t);
  assert.match((await send('/text/morning-signal')).text, /Model list\nOther, another\nGPT Sol, subscription/);
  for (const key of ['CONSOLE_ACCESS_TEAM', 'CONSOLE_ACCESS_AUD', 'CONSOLE_WRITERS', 'CONSOLE_ORIGIN']) {
    const { authorize, invalid } = config({ ...env, [key]: ' ' });
    assert.deepEqual([authorize, invalid], [undefined, []]);
  }
  delete podcast.authorize;
  assert.doesNotMatch(await page(), /<form/);
  assert.equal((await post()).status, 403);
  assert.equal(puts.length, 0);
});

test('the redirect shows the last successful pick even with a cached page and a later failed PUT', async (t) => {
  const { page, post, puts, podcast, events } = start(t, '/next');
  const before = await page();
  assert.match(before, /<form method="post" action="\/next\/own\/morning-signal\/model">/);
  assert.match(before, /<option value="other" selected>/);
  const response = await post();
  assert.equal(response.status, 303);
  assert.deepEqual(events.at(-1), { event: 'morning-signal-model', outcome: 'saved', model: 'gpt-sol' });
  assert.equal(response.location, '/next/p/morning-signal');
  const saved = JSON.parse(puts[0] ?? '');
  assert.deepEqual(saved, { model: 'gpt-sol', by: email, at: new Date(saved.at).toISOString() });
  assert.match(await page(), /<option value="gpt-sol" selected>/);
  assert.equal((await post('model=other')).status, 303);
  assert.equal(puts.length, 2);
  assert.ok(podcast.store);
  podcast.store.put = async () => {
    throw new Error('private');
  };
  assert.equal((await post()).status, 502);
  assert.deepEqual(events.at(-1), {
    event: 'morning-signal-model',
    outcome: 'failed',
    reason: 'put',
    model: 'gpt-sol',
  });
  assert.match(await page(), /<option value="other" selected>/);
});

test('refused picks never write or log the token, email or rejected model', async (t) => {
  const { post, puts, events, state, s3, page } = start(t);
  async function refused(reason: string, response: ReturnType<typeof post>, status = 403) {
    const result = await response;
    assert.equal(result.status, status);
    assert.equal(result.text, reason);
    assert.deepEqual(events.splice(0), [{ event: 'morning-signal-model', outcome: 'refused', reason, model: null }]);
    assert.equal(puts.length, 0);
  }
  await refused('origin', post(undefined, token(), 'https://foreign.invalid'));
  await refused('origin', post(undefined, token(), ''));
  await refused('no_token', post(undefined, ''));
  await refused('invalid_token', post(undefined, token({}, 'HS256')));
  await refused('signature', post(undefined, token().replace(/\.[^.]+$/, '.AAAA')));
  await refused('audience', post(undefined, token({ aud: ['other'] })));
  await refused('expired', post(undefined, token({ exp: 0 })));
  await refused('not_allowed', post(undefined, token({ email: 'other@example.invalid' })));
  await refused('unknown_model', post('model=made-up'), 400);
  await refused('unknown_model', post('model=hidden'), 400);
  await refused('bad_form', post('model=other&model=gpt-sol'), 400);
  await refused('bad_form', post('model=gpt-sol'.padEnd(1025)), 400);
  assert.match(await page(), /<form method="post" action="\/own\/morning-signal\/model">/);
  events.length = 0;
  state.read_at = new Date(0).toISOString();
  await refused('model_list', post());
  s3.get = async () => {
    throw new Error('private');
  };
  await refused('model_list', post());
  assert.equal((await post(undefined, token(), origin, '/own/morning-signal')).status, 405);
});

test('a PUT signs the actual payload and propagates an S3 failure', async (t) => {
  const store = bucket('fixture', 'test', async () => ({ id: 'id', secret: 'secret', token: '', expires: Infinity }));
  const body = '{"model":"gpt-sol"}';
  const sent = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, _init: RequestInit) => new Response('', { status: 503 }),
  );
  assert.ok(store.put);
  await assert.rejects(store.put('schedule/model.json', body), /S3 answered 503/);
  const [url, init] = sent.mock.calls[0]?.arguments ?? [];
  assert.equal(url, 'https://fixture.s3.test.amazonaws.com/schedule/model.json');
  assert.equal(init?.method, 'PUT');
  assert.equal(init?.body, body);
  assert.equal(new Headers(init?.headers).get('x-amz-content-sha256'), createHash('sha256').update(body).digest('hex'));
});
