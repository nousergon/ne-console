import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { type IncomingMessage, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { text as read } from 'node:stream/consumers';
import { type TestContext, test } from 'node:test';
import { type Records, serve } from '../src/main.ts';
import { config } from '../src/morningsignal.ts';
import { page } from '../src/shipru.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-12-28T18:00:00Z');
const render = (rows: unknown[]) => page({ generated_utc: now.toISOString(), rows }, '', '', now);
const settings = { write: ['<a>'], review: ['b&'], parallel: 2 };
const allowed = { write: ['<a>', 'b&'], review: ['b&', '<a>'], parallel: 4 };
const row = { table: 'switches', allowed, settings, now: settings, chosen: false, wrong: null };

test('a missing, ambiguous or malformed row never passes for settings in force', () => {
  for (const rows of [
    [],
    [row, row],
    [{ ...row, allowed: null }],
    [{ ...row, settings: { ...settings, write: [] } }],
    [{ ...row, now: { ...settings, review: ['b', 1] } }],
    [{ ...row, now: { ...settings, parallel: 1.5 } }],
    [{ ...row, chosen: 'false' }],
    [{ ...row, wrong: false }],
  ])
    assert.match(text(render(rows)), /## Settings in force\nnot known\n/);
});

test('writer and reviewer names are escaped even when nobody changed the defaults', () => {
  const page = render([row]);
  assert.match(page, /<td>&#60;a&#62;<\/td><td>b&#38;<\/td>/);
  assert.doesNotMatch(page, /<a>|Defaults|changed the defaults/);
});

test('plain text keeps the actual order, defaults and warning when the chosen settings failed', () => {
  const current = { write: allowed.review, review: allowed.write, parallel: 3 };
  const page = render([{ ...row, chosen: true, now: current, wrong: '<reason>' }]);
  assert.doesNotMatch(page, /<reason>/);
  const plain = text(page);
  assert.match(plain, /A person changed the defaults/);
  assert.match(plain, /Shipru does not follow the chosen settings\. <reason>/);
  assert.ok(plain.includes('| Now | b& → <a> | <a> → b& | 3 |'));
  assert.ok(plain.includes('| Defaults | <a> | b& | 2 |'));
});

const origin = 'https://console.invalid';
const email = 'writer@example.invalid';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(claims = {}) {
  const exp = Date.now() / 1000 + 300;
  const input = `${encode({ alg: 'RS256', kid: 'one' })}.${encode({ aud: 'console', email, exp, ...claims })}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}
const good = 'write=b%26&write=%3Ca%3E&review=&review=b%26&parallel=4&until=';

async function start(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ keys: [{ kid: 'one', ...publicKey.export({ format: 'jwk' }) }] }),
  );
  const folder = await mkdtemp(join(tmpdir(), 'switches-'));
  t.after(() => rm(folder, { recursive: true }));
  const file = join(folder, 'shipru.json');
  await writeFile(file, 'earlier');
  const record = { generated_utc: now.toISOString(), rows: [row] as unknown[] };
  const records: Records = {
    s3: { list: async () => [], get: async () => JSON.stringify(record) },
    sources: { shipru: 'shipru' },
    switches: folder,
    podcast: config({
      CONSOLE_ACCESS_TEAM: 'team.invalid',
      CONSOLE_ACCESS_AUD: 'console',
      CONSOLE_WRITERS: email,
      CONSOLE_ORIGIN: origin,
    }),
  };
  const events: unknown[] = [];
  const server = serve((event, fields) => events.push({ event, ...fields }), '/next', records);
  async function send(path: string, body?: string, headers: Record<string, string> = {}) {
    const [client, socket] = duplexPair();
    server.emit('connection', socket);
    const method = body === undefined ? 'GET' : 'POST';
    const req = request({ path: `/next${path}`, method, headers, createConnection: () => client });
    req.end(body);
    const [res] = (await once(req, 'response')) as [IncomingMessage];
    return { status: res.statusCode, location: res.headers.location, text: await read(res) };
  }
  const post = (body = good, jwt = token(), from = origin) =>
    send('/own/shipru/switches', body, {
      'content-type': 'application/x-www-form-urlencoded',
      origin: from,
      ...(jwt && { 'cf-access-jwt-assertion': jwt }),
    });
  async function refused(reason: string, response: ReturnType<typeof post>, status = 400) {
    const result = await response;
    assert.deepEqual([result.status, result.text], [status, reason]);
    assert.deepEqual(events.splice(0), [{ event: 'shipru-switches', outcome: 'refused', reason }]);
    assert.equal(await readFile(file, 'utf8'), 'earlier');
    assert.deepEqual(await readdir(folder), ['shipru.json']);
  }
  return { file, folder, history: join(folder, 'shipru-changes.json'), record, records, events, send, post, refused };
}

test('a stranger, another origin or a value outside what is allowed never changes the file', async (t) => {
  const { post, refused } = await start(t);
  await refused('no_token', post(good, ''), 403);
  await refused('signature', post(good, token().replace(/\.[^.]+$/, '.AAAA')), 403);
  await refused('not_allowed', post(good, token({ email: 'other@example.invalid' })), 403);
  await refused('origin', post(good, token(), 'https://foreign.invalid'), 403);
  await refused('bad_form', post(''));
  await refused('bad_form', post(`${good}&parallel=1`));
  await refused('unknown_name', post(good.replace('write=b%26', 'write=c')));
  await refused('unknown_name', post(good.replace('review=&', 'review=c&')));
  await refused('repeated_name', post(good.replace('write=b%26', 'write=%3Ca%3E')));
  await refused('repeated_name', post(good.replace('review=&', 'review=b%26&')));
  await refused('no_writer', post('write=&write=&review=b%26&parallel=1&until='));
  await refused('no_reviewer', post('write=b%26&review=&parallel=1&until='));
  for (const parallel of ['', '0', '5', '1.5', '-1', '1e0'])
    await refused('bad_parallel', post(good.replace('parallel=4', `parallel=${parallel}`)));
  // 10 AM PT is this very moment; 2:30 AM on 14 March does not exist.
  await refused('past_until', post(`${good}2026-12-28T10:00`));
  for (const until of ['soon', '2027-02-30T10:00', '2027-03-14T02:30']) await refused('bad_until', post(good + until));
});

test('a missing folder setting, sign-in setting or fresh row leaves no form and refuses a save', async (t) => {
  const { record, records, events, send, refused, post } = await start(t);
  const { switches = '', podcast = config({}) } = records;
  async function closed(reason: string, body = good) {
    const page = await send('/own/shipru');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /<form/);
    events.length = 0;
    await refused(reason, post(body), 403);
    // Past the 30 s that page reads are shared, so the next case reads its own record.
    t.mock.timers.tick(31_000);
  }
  delete records.switches;
  await closed('config');
  records.switches = switches;
  records.podcast = config({});
  await closed('config');
  records.podcast = podcast;
  record.generated_utc = '2026-12-28T16:00:00Z';
  await closed('settings_row');
  record.generated_utc = now.toISOString();
  record.rows = [];
  await closed('settings_row', 'defaults=1');
});

test('a save keeps the order, turns Pacific time into UTC in winter and summer, and leads back', async (t) => {
  const { file, folder, events, post } = await start(t);
  const saved = async (body: string) => {
    const { status, location } = await post(body);
    assert.deepEqual([status, location], [303, '/next/p/shipru']);
    assert.deepEqual((await readdir(folder)).sort(), ['shipru-changes.json', 'shipru.json']);
    return JSON.parse(await readFile(file, 'utf8'));
  };
  const stamp = { by: email, at: now.toISOString() };
  const choice = { write: ['b&', '<a>'], review: ['b&'], parallel: 4, ...stamp };
  assert.deepEqual(await saved(good), choice);
  assert.deepEqual(await saved(good), choice);
  assert.deepEqual(await saved(`${good}2027-01-31T00:00`), { ...choice, until: '2027-01-31T08:00:00Z' });
  assert.deepEqual(await saved(`${good}2027-07-01T00:00`), { ...choice, until: '2027-07-01T07:00:00Z' });
  assert.deepEqual(await saved(`${good}&defaults=1`), stamp);
  const chosen = { event: 'shipru-switches', outcome: 'saved', reason: 'chosen' };
  assert.deepEqual(events, [chosen, chosen, chosen, chosen, { ...chosen, reason: 'defaults' }]);
});

test('a save never lets other users on the host read the email, and Shipru can still read it by group', async (t) => {
  const { file, history, post } = await start(t);
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  assert.equal((await post()).status, 303);
  for (const path of [file, history]) assert.equal((await stat(path)).mode & 0o777, 0o640);
});

test('a failed write leaves no draft and does not block the next save', async (t) => {
  const { file, folder, history, events, post } = await start(t);
  // A folder in the file's place makes the rename fail after the draft is written.
  await rm(file);
  await mkdir(file);
  assert.equal((await post()).status, 502);
  assert.deepEqual(await readdir(folder), ['shipru.json']);
  assert.deepEqual(events, [{ event: 'shipru-switches', outcome: 'failed', reason: 'write' }]);
  await rm(file, { recursive: true });
  assert.equal((await post('defaults=1')).status, 303);
  assert.deepEqual(JSON.parse(await readFile(history, 'utf8')), [{ by: email, at: now.toISOString() }]);
});

test('the form opens on the settings in force, uses the refresh that keeps edits, and stays out of plain text', async (t) => {
  const { send } = await start(t);
  const { text: page } = await send('/p/shipru');
  assert.match(page, /<form method="post" action="\/next\/own\/shipru\/switches">/);
  const nobody = '<option value="">nobody</option>';
  assert.ok(page.includes(`1st writer <select name="write">${nobody}<option value="&#60;a&#62;" selected>`));
  const second = page.split('2nd reviewer ')[1]?.split('</select>')[0] ?? '';
  assert.ok(second.startsWith(`<select name="review">${nobody}`));
  assert.doesNotMatch(second, /selected/);
  assert.match(page, /name="parallel" min="1" max="4" value="2"/);
  assert.match(page, /Shipru could not refresh/);
  assert.doesNotMatch((await send('/text/shipru')).text, /1st writer/);
});

test('an eleventh change drops only the oldest choice and leaves the newest first', async (t) => {
  const { file, history, post, send } = await start(t);
  const expected = [];
  for (let i = 0; i < 11; i++) {
    assert.equal((await post(i === 10 ? 'defaults=1' : `${good}2027-01-31T00:00`)).status, 303);
    expected.unshift(JSON.parse(await readFile(file, 'utf8')));
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(JSON.parse(await readFile(history, 'utf8')), expected.slice(0, 10));
  const page = (await send('/own/shipru')).text.split('</form>')[1] ?? '';
  assert.equal(page.split(email).length - 1, 10);
  assert.doesNotMatch(page, /<a>/);
  assert.match(
    text(page),
    /10:00 AM PT .*Back to the defaults[\s\S]*Writers: b& → <a>. Reviewers: b&. Issues at once: 4. Until .*12:00 AM PT/,
  );
});

test('a broken list never looks empty or stops a save from starting a new list', async (t) => {
  const { file, history, post, send } = await start(t);
  const page = async () => (await send('/own/shipru')).text;
  assert.match(await page(), /Last 10 changes<\/h3><p>No changes yet/);
  const stamp = { by: email, at: now.toISOString() };
  const damaged = Buffer.from(JSON.stringify([stamp]));
  damaged[damaged.indexOf(email)] = 0xff;
  for (const broken of ['[', damaged, JSON.stringify([{ ...stamp, write: ['a'] }])]) {
    await writeFile(history, broken);
    assert.match(await page(), /Last 10 changes<\/h3><p>not known/);
    assert.equal((await post()).status, 303);
    assert.deepEqual(JSON.parse(await readFile(history, 'utf8')), [JSON.parse(await readFile(file, 'utf8'))]);
  }
});

test('a failed history write is logged without failing the saved choice or leaving a draft', async (t) => {
  const { file, folder, history, post, events } = await start(t);
  await mkdir(history);
  assert.equal((await post('defaults=1')).status, 303);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { by: email, at: now.toISOString() });
  assert.deepEqual(events, [{ event: 'shipru-switches', outcome: 'saved', reason: 'history_write_failed' }]);
  assert.deepEqual((await readdir(folder)).sort(), ['shipru-changes.json', 'shipru.json']);
});

test('overlapping saves do not lose a change or put the earlier choice first', async (t) => {
  const { file, history, post } = await start(t);
  await Promise.all([post(), post('defaults=1')]);
  const rows = JSON.parse(await readFile(history, 'utf8'));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], JSON.parse(await readFile(file, 'utf8')));
  assert.notDeepEqual(rows[0], rows[1]);
});
