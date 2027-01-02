/** Morning Signal: the setting for the next run and what actually ran and reached the feed. */
import { access } from './access.ts';
import { day, heading, problems, type Tone, table, verdict } from './blocks.ts';
import { pacific } from './cycle.ts';
import { html } from './page.ts';
import { fresh, instant, type Json, json, list, object, text } from './record.ts';
import { bucket, type S3 } from './s3.ts';

export const SETTING = 'schedule/model.json';
export const MODEL_PATH = '/own/morning-signal/model';
const FEED = 'CONSOLE_PODCAST_FEED';
const DEFAULT = 'GPT Sol, subscription';
const UNKNOWN = 'not known';
const INTRO =
  'Which model writes the morning episode, and how the last 14 days went. A pick counts from the next run, 4 AM PT.';

export function config(env: NodeJS.ProcessEnv) {
  const missing: string[] = [];
  function configured(key: string) {
    const value = env[key]?.trim();
    if (!value) missing.push(key);
    return value;
  }
  const name = configured('CONSOLE_PODCAST_BUCKET');
  const region = configured('CONSOLE_PODCAST_REGION');
  return {
    ...access(env),
    store: name && region ? bucket(name, region) : undefined,
    feed: configured(FEED),
    models: configured('CONSOLE_MODEL_LIST'),
    missing,
  };
}
export type Config = ReturnType<typeof config>;

/** Only a missing object means the default. json() would also hide a denied or malformed read. */
async function setting(store: S3 | undefined, key = SETTING): Promise<Json | undefined> {
  if (!store) return {};
  try {
    return object(JSON.parse(await store.get(key)));
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'S3 answered 404') return {};
    // Keep the previous pick until the first write to the schedule.
    return key === SETTING ? setting(store, 'ops/llm_model.json') : undefined;
  }
}

type Feed = Map<string, string[]>;

// RSS uses RFC 822 dates. Check the calendar day before applying the zone because Date.parse rolls 31 Feb into March.
function published(value: string): number | undefined {
  const iso = instant(value);
  if (iso !== undefined) return iso;
  const parts =
    /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+)?((\d{1,2}) [A-Za-z]{3} \d{4}) (?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)? (?:[A-Z]{2,3}|[+-](?:[01]\d|2[0-3])[0-5]\d)$/.exec(
      value,
    );
  if (!parts || new Date(`${parts[1]} GMT`).getUTCDate() !== Number(parts[2])) return;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** Read the two text fields of each RSS item. Check nesting so a cut-short feed cannot report missing episodes. */
function parse(xml: string): Feed | undefined {
  const episodes: Feed = new Map();
  const stack: string[] = [];
  let channel = false;
  let closed = false;
  let date: string | undefined;
  let duration: string | undefined;
  let body = '';
  const tokens =
    /[^<]+|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/?[\w:.-]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?\s*>/gy;
  let end = 0;
  for (const [token] of xml.matchAll(tokens)) {
    end += token.length;
    if (token.startsWith('<!--') || token.startsWith('<?')) continue;
    if (!token.startsWith('<') || token.startsWith('<![CDATA[')) {
      if (stack.length <= 2 && token.trim()) return;
      body += token.startsWith('<') ? token.slice(9, -3) : token;
      continue;
    }
    const tag = /^<\/?([\w:.-]+)/.exec(token)?.[1];
    if (!tag || closed) return;
    if (!token.startsWith('</')) {
      if (stack.at(-1) === 'pubDate' || stack.at(-1) === 'itunes:duration') return;
      if (!stack.length && tag !== 'rss') return;
      if (tag === 'channel') {
        if (channel || stack.join('/') !== 'rss') return;
        channel = true;
      }
      if (tag === 'item' && stack.join('/') !== 'rss/channel') return;
      stack.push(tag);
      body = '';
      if (!token.endsWith('/>')) continue;
    }
    if (token.startsWith('</') && !/^<\/[\w:.-]+\s*>$/.test(token)) return;
    if (stack.pop() !== tag) return;
    if (!stack.length) closed = true;
    if (stack.at(-1) === 'item') {
      if (tag === 'pubDate') {
        if (date !== undefined) return;
        date = body.trim();
      }
      if (tag === 'itunes:duration') {
        if (duration !== undefined) return;
        duration = body.trim();
      }
    }
    if (tag === 'item') {
      if (!date || !duration) return;
      const at = published(date);
      if (at === undefined || !/^\d{1,9}(?::[0-5]\d){0,2}$/.test(duration)) return;
      const key = pacific(at);
      const lengths = episodes.get(key) ?? [];
      lengths.push(
        duration.includes(':')
          ? duration
          : `${Math.floor(Number(duration) / 60)}:${String(Number(duration) % 60).padStart(2, '0')}`,
      );
      episodes.set(key, lengths);
      date = duration = undefined;
    }
    body = '';
  }
  return end === xml.length && closed && channel ? episodes : undefined;
}

async function feed(url: string | undefined) {
  if (!url) return;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (response.status === 200) return parse(await response.text());
  } catch {
    return undefined;
  }
}

export async function read(records: S3 | undefined, source: Config, now: Date) {
  const today = Date.parse(pacific(now));
  const days = Array.from({ length: 14 }, (_, i) => day(new Date(today - i * 86_400_000)));
  const [pick, models, published, decisions] = await Promise.all([
    setting(source.store),
    json(records, source.models),
    feed(source.feed),
    Promise.all(
      days.map(async (date) => ({
        date,
        decision: await json(source.store, `ops/llm_decisions/${date}-am.llm_decision.json`),
      })),
    ),
  ]);
  return { pick, models, feed: published, decisions, missing: source.missing, invalid: source.invalid };
}

const zone = { timeZone: 'America/Los_Angeles' };
const date = new Intl.DateTimeFormat('en-GB', { ...zone, day: 'numeric', month: 'short' });
const hour = new Intl.DateTimeFormat('en-US', { ...zone, hour: 'numeric', minute: '2-digit' });
const when = (at: number) => `${hour.format(at)} PT`;

export function choices(record: Json, now: Date) {
  const at = instant(record.read_at);
  if (at === undefined || at > now.getTime()) return;
  const { value } = fresh({ generated_at: record.read_at, models: record.models }, now, 3 * 3_600_000, 'model list', {
    models: 'list',
  });
  if (!value.models) return;
  const seen = new Set<string>();
  const names = new Map<string, string>();
  for (const row of list(value.models)) {
    const id = text(row.id).trim();
    if (row.description != null && typeof row.description !== 'string') return;
    if (!id) continue;
    if (seen.has(id)) return;
    seen.add(id);
    const name = text(row.display_name).trim();
    if (!name) continue;
    const description = text(row.description).trim();
    names.set(id, description ? `${name}, ${description}` : name);
  }
  return names;
}

function current({ pick, models }: Awaited<ReturnType<typeof read>>, names: Map<string, string> | undefined) {
  if (pick === undefined) {
    const matches = names && [...names].filter(([, name]) => name === DEFAULT);
    return { label: `${DEFAULT} (the setting)`, selected: matches?.length === 1 ? matches[0]?.[0] : undefined };
  }
  const model = text(pick.model).trim();
  const by = text(pick.by).trim();
  const at = instant(pick.at);
  if (!model || !by || at === undefined) return { label: 'not known: the setting could not be read' };
  let name = names?.get(model);
  if (names && !name && !list(models.models).some((row) => text(row.id).trim() === model)) {
    name = `${model} (not in the router's list)`;
  }
  return { label: `${name ?? model} — picked by ${by}, ${date.format(at)} ${when(at)}`, selected: model };
}

function history({ feed, decisions, missing }: Awaited<ReturnType<typeof read>>) {
  if (!feed) {
    return problems([
      missing.includes(FEED)
        ? `The last 14 days are not known: ${FEED} is not set.`
        : 'not known: the feed could not be read',
    ]);
  }
  const rows = decisions.map(({ date, decision }) => {
    const at = instant(decision.ts);
    const used = text(decision.used_model).trim();
    const lengths = feed.get(date);
    const episode = lengths ? `out, ${lengths.join(', ')}` : 'no episode';
    const tone: Tone = lengths ? 'plain' : 'bad';
    return {
      tone,
      cells: [
        episode,
        date,
        at === undefined ? UNKNOWN : when(at),
        used || UNKNOWN,
        lengths ? '' : 'reason in the run log',
      ],
    };
  });
  return table(['Episode', 'Day', 'Time', 'Model', 'Note'], rows, UNKNOWN);
}

export function page(found: Awaited<ReturnType<typeof read>>, now: Date, action?: string): string {
  const names = choices(found.models, now);
  const { label: model, selected } = current(found, names);
  const available = names && [...names];
  const form =
    action && available?.length
      ? `<form method="post" action="${html(action)}"><select name="model" aria-label="Model" required>
        ${selected && names?.get(selected) ? '' : '<option value="" disabled selected>Choose a model</option>'}
        ${available.map(([id, name]) => `<option value="${html(id)}"${id === selected ? ' selected' : ''}>${html(name)}</option>`).join('')}
      </select><button>Use from the next run</button></form>`
      : '';
  return [
    verdict(INTRO, !available?.length || !found.feed || model.startsWith(UNKNOWN) ? 'unknown' : 'plain'),
    problems([
      ...found.missing.map((key) => `${key} is missing.`),
      ...found.invalid.map((key) => `${key} is not valid, so no model can be picked here.`),
    ]),
    heading('Model now'),
    `<p>${html(model)}</p>`,
    heading('Model list'),
    form ||
      (available?.length
        ? available.map(([, name]) => `<p>${html(name)}</p>`).join('')
        : problems([
            names
              ? 'not known: the model list offers no model'
              : 'not known: the model list is unreadable or out of date',
          ])),
    heading('Last 14 days'),
    history(found),
  ].join('');
}
