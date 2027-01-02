import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWN } from '../src/main.ts';
import { config, MODEL_PATH, page, read, SETTING } from '../src/morningsignal.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';

const now = new Date('2027-01-02T15:10:00Z');
const pick = { model: 'gpt-sol-plan', by: 'owner', at: '2027-01-02T15:00:00Z' };
const models = [
  { id: 'other', mode: 'api', display_name: 'GPT Sol', description: 'per call' },
  { id: 'hidden', mode: 'plan' },
  { id: pick.model, mode: 'plan', display_name: 'GPT Sol', description: 'subscription' },
];
const router = { read_at: pick.at, models };
const item = (date: string, length: string) =>
  `<item><pubDate>${date}</pubDate><itunes:duration>${length}</itunes:duration></item>`;
const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="urn:itunes"><channel>
  <description><![CDATA[<item>]]></description>
  ${item('Wed, 30 Dec 2026 13:00:00 GMT', '761')}
  ${item('Thu, 31 Dec 2026 13:00:00 GMT', '10:01')}
  ${item('Fri, 01 Jan 2027 01:00:00 GMT', '9:10')}
</channel></rss>`;

const feedUrl = (xml: string) => `data:application/rss+xml,${encodeURIComponent(xml)}`;

async function load(setting: unknown = pick, feed = rss, record: unknown = router, at = now) {
  const store: S3 = {
    list: async () => [],
    async get(key) {
      const day = /^ops\/llm_decisions\/(2026-12-3[01]|2027-01-01)-am\.llm_decision\.json$/.exec(key)?.[1];
      if (day) return JSON.stringify({ ts: `${day}T12:03:00Z`, used_model: 'writer' });
      if (key !== SETTING) throw new Error('S3 answered 404');
      if (setting instanceof Error) throw setting;
      return JSON.stringify(setting);
    },
  };
  const records: S3 = { list: async () => [], get: async () => JSON.stringify(record) };
  return read(records, { store, models: 'fixture', feed: feedUrl(feed), missing: [], invalid: [] }, at);
}

test('models sharing a name stay distinct in router order and the pick uses Pacific time', async () => {
  const out = text(page(await load(), now));
  assert.match(out, /GPT Sol, subscription — picked by owner, 2 Jan 7:00 AM PT/);
  assert.match(out, /Model list\nGPT Sol, per call\nGPT Sol, subscription/);
});

test('only a missing setting uses the default, never a denied or partial read', async () => {
  assert.match(text(page(await load(new Error('S3 answered 404')), now)), /GPT Sol, subscription \(the setting\)/);
  for (const bad of [new Error('private'), { model: 'private' }]) {
    const out = text(page(await load(bad), now));
    assert.match(out, /not known: the setting could not be read/);
    assert.doesNotMatch(out, /private|\(the setting\)/);
  }
});

test('a removed model keeps its id and an expired or unreadable list cannot claim it was removed', async () => {
  const found = await load({ ...pick, model: 'retired' });
  assert.match(text(page(found, now)), /retired \(not in the router's list\)/);
  for (const out of [page(found, new Date('2027-01-02T18:00:01Z')), page(await load(pick, rss, {}), now)]) {
    assert.match(out, /not known: the model list/);
    assert.doesNotMatch(out, /per call|not in the router/);
  }
});

test('Pacific days keep both episodes and show the writer even when nothing was published', async () => {
  const at = new Date('2027-01-02T07:59:00Z');
  const out = text(page(await load(pick, rss, router, at), at));
  const days = out.split('\n').filter((line) => line.includes(' | 202'));
  assert.equal(days.length, 14);
  assert.match(days[0] ?? '', /no episode \[RED\] .*2027-01-01 .*4:03 AM PT .*writer .*reason in the run log/);
  assert.match(days[1] ?? '', /10:01, 9:10 .*2026-12-31/);
  assert.match(days[2] ?? '', /12:41 .*2026-12-30 .*4:03 AM PT .*writer/);
  assert.match(days.at(-1) ?? '', /2026-12-19 \| not known \| not known/);
});

test('an unreadable or truncated feed never reports a missed episode', async () => {
  for (const feed of [
    'unreadable',
    rss.slice(0, -20),
    rss.replace('761', 'bad'),
    rss.replace('30 Dec 2026', '31 Feb 2026'),
    rss.replace('</item>', '</item broken="yes">'),
    rss.replace('Wed, 30 Dec 2026 13:00:00 GMT', '1'),
  ]) {
    const out = text(page(await load(pick, feed), now));
    assert.equal(out.split('## Last 14 days\n')[1], 'not known: the feed could not be read\n');
  }
});

test('missing configuration names each absent setting', async () => {
  const build = OWN['morning-signal'];
  assert.ok(build);
  const out = text(await build({ sources: {} }, now, () => {}, new URLSearchParams()));
  assert.equal(out.split('## Last 14 days\n')[1], 'The last 14 days are not known: CONSOLE_PODCAST_FEED is not set.\n');
  for (const name of ['CONSOLE_PODCAST_BUCKET', 'CONSOLE_PODCAST_REGION', 'CONSOLE_PODCAST_FEED', 'CONSOLE_MODEL_LIST'])
    assert.ok(out.includes(name));
});

test('a cached read just before Pacific midnight cannot hide the new day', async () => {
  const build = OWN['morning-signal'];
  assert.ok(build);
  const records = { sources: {}, podcast: config({ CONSOLE_PODCAST_FEED: feedUrl(rss) }) };
  const show = async (at: string) => text(await build(records, new Date(at), () => {}, new URLSearchParams()));
  assert.match(await show('2027-01-02T07:59:59Z'), /2027-01-01/);
  assert.match(await show('2027-01-02T08:00:00Z'), /2027-01-02/);
});

test('two unnamed models leave nine choices, including a model with only a name', async () => {
  const rows = [
    ...models,
    { id: 'm1', display_name: 'Model One' },
    { id: 'unnamed' },
    ...Array.from({ length: 6 }, (_, i) => ({ id: `extra-${i}`, display_name: `Extra ${i}`, description: '' })),
  ];
  const found = await load(pick, rss, { ...router, models: rows });
  const out = page(found, now, MODEL_PATH);
  assert.match(out, /<select name="model"/);
  assert.match(out, /<option value="gpt-sol-plan" selected>GPT Sol, subscription<\/option>/);
  assert.match(out, /<button>Use from the next run<\/button>/);
  assert.equal(out.match(/<option /g)?.length, 9);
  assert.match(out, /<option value="m1">Model One<\/option>/);
  assert.doesNotMatch(out, /value="(?:hidden|unnamed)"/);
  assert.doesNotMatch(page(found, now), /<form/);
  assert.doesNotMatch(page(found, new Date('2027-01-02T18:00:01Z'), MODEL_PATH), /<form/);
});

test('an unnamed current model is still in the router but cannot be reselected', async () => {
  const found = await load({ ...pick, model: 'hidden' });
  const out = page(found, now, MODEL_PATH);
  assert.match(out, /hidden — picked by owner/);
  assert.match(out, /<option value="" disabled selected>/);
});

test('rows without ids or names cannot supply a choice', async () => {
  const rows = [{ display_name: 'No id' }, { id: 'hidden' }];
  const out = page(await load(pick, rss, { ...router, models: rows }), now, MODEL_PATH);
  assert.doesNotMatch(out, /<form/);
  assert.match(out, /the model list offers no model/);
});

test('duplicate ids and non-text descriptions invalidate even a partly named list', async () => {
  for (const row of [models[0], { id: 'hidden', display_name: 'Duplicate' }, { id: 'bad', description: 1 }]) {
    const found = await load(pick, rss, { ...router, models: [...models, row] });
    assert.doesNotMatch(page(found, now, MODEL_PATH), /<form/);
  }
});

test('a partial setting or ambiguous default cannot preselect a model', async () => {
  const missing = new Error('S3 answered 404');
  const duplicate = { ...models[2], id: 'another' };
  for (const found of [
    await load({ model: pick.model }),
    await load(missing, rss, { ...router, models: [...models, duplicate] }),
  ]) {
    assert.match(page(found, now, MODEL_PATH), /<option value="" disabled selected>/);
  }
  assert.match(page(await load(missing), now, MODEL_PATH), /<option value="gpt-sol-plan" selected>/);
});
