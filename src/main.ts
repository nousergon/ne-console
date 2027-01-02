import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { page as backOffice, read as waitingReviews } from './backoffice.ts';
import { read as changeFile, block as changeLog } from './changes.ts';
import { page as costs, read as ledger } from './costs.ts';
import { page as crucible, read as trading } from './crucible.ts';
import { pacific } from './cycle.ts';
import { page as data, read as feeds } from './data.ts';
import { page as delivery, read as work } from './delivery.ts';
import { AGENTS, page as agentPage, read as agentRead } from './gen.ts';
import { page as home, merges } from './home.ts';
import { EVERY_MS, reader } from './live.ts';
import { DRILL_PATH, page as media, read as readings, readTicks, tick } from './media.ts';
import { MENU } from './menu.ts';
import { page as models } from './models.ts';
import {
  choices,
  read as episodes,
  MODEL_PATH,
  page as morningSignal,
  type Config as Podcast,
  config as podcast,
  SETTING,
} from './morningsignal.ts';
import { judge } from './now.ts';
import { read as nightly } from './overnight.ts';
import { render } from './page.ts';
import { itemKey, read as moves, page as path } from './path.ts';
import { page as plan, read as tracks } from './plan.ts';
import { read as box, page as platform, readShared } from './platform.ts';
import { read as goals, page as priorities } from './priorities.ts';
import { components } from './products.ts';
import { read as rebuild, section } from './rebuild.ts';
import { fresh, json, list, record } from './record.ts';
import { page as resources } from './resources.ts';
import { page as router, read as routes } from './router.ts';
import { bucket, type S3 } from './s3.ts';
import { SHARE, SHIPRU_MAX_MS, shareDays, page as shipru } from './shipru.ts';
import { LEVELS } from './sizes.ts';
import { page as sprints } from './sprints.ts';
import { changes, choose, SWITCHES_PATH, save } from './switches.ts';
import { text, tiles } from './text.ts';
import { meters } from './usage.ts';
import { read as snapshot, page as wiki } from './wiki.ts';
import { page as board, holder, read as inFlight, slice } from './work.ts';

export type Log = (event: string, fields?: Record<string, unknown>) => void;
/** The path the console is served under on its host, such as `/next`; empty at the root. */
export const BASE_PATH = /^(\/[a-z0-9-]+)*$/;
/** Where the shell's own pages read their records: deployment facts, from the environment. */
export type Records = {
  s3?: S3;
  trading?: S3;
  podcast?: Podcast;
  /** The folder Shipru reads its chosen settings from. */
  switches?: string;
  sources: { shipru?: string };
  asks?: string;
  components?: string;
  /** What the keys of the daily drills start with. */
  drills?: string;
  /** The file of the reader's drill ticks (CONSOLE_DRILL_TICKS), in the shell's state folder. */
  ticks?: string;
  /** The deployment's single-name limit, shown beside the largest holding. */
  nameLimitPct?: number;
};
/** The console's change log, as this release was built. */
const LOG = changeFile();
/** Reads of the records are shared for this long, so open pages and reloads don't multiply them. */
const SHARED_MS = 30_000;
/** Records written once a day or less are read at most this often: their pages list many objects. */
const SLOW_MS = 900_000;
const shared = new WeakMap<Records, Map<string, { at: number; found: Promise<unknown> }>>();
function recent<T>(records: Records, name: string, at: Date, read: () => Promise<T>, keep = SHARED_MS): Promise<T> {
  const mine = shared.get(records) ?? new Map<string, { at: number; found: Promise<unknown> }>();
  shared.set(records, mine);
  const last = mine.get(name);
  if (last && at.getTime() - last.at <= keep) return last.found as Promise<T>;
  const found = read();
  mine.set(name, { at: at.getTime(), found });
  return found;
}
const sharedShipru = (records: Records, at: Date) =>
  recent(records, 'shipru', at, () => json(records.s3, records.sources.shipru));

async function sharedWork(records: Records, at: Date) {
  const runner = sharedShipru(records, at);
  const found = await recent(records, 'work', at, async () => inFlight(records.s3, await runner));
  // The board may have been cached later than the runner's report.
  return { ...found, shipru: await runner };
}

/** The pages: each reads its records in S3, never the database. */
/** One live reader for the process, so every request shares its readings; made with the first request's log. */
let live: ReturnType<typeof reader> | undefined;

export const OWN: Record<
  string,
  (records: Records, at: Date, log: Log, query: URLSearchParams, base?: string) => Promise<string>
> = {
  home: async (records, at, log) => {
    const [waiting, parts, trades, spend, runner, usage, overnight] = await Promise.all([
      recent(records, 'asks', at, () => record(records.s3, records.asks, 'list of asks')),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
      recent(records, 'crucible', at, () => trading(records.s3, records.trading)),
      recent(records, 'costs', at, () => ledger(records.s3)),
      sharedShipru(records, at),
      recent(records, 'usage', at, () => meters(records.s3)),
      recent(records, 'overnight', at, () => nightly(records.s3)),
    ]);
    const lines = judge(
      {
        configured: records.s3 !== undefined,
        shipru: records.sources.shipru === undefined ? undefined : { report: runner },
      },
      at,
      merges(waiting, at),
    );
    log('home', {
      asks: waiting.rows.length,
      components: parts.rows.length,
      lines: lines.length,
      unknown: lines.filter((line) => line.state === 'Unknown').length,
    });
    return home(
      { waiting, lines, components: parts, trading: trades, costs: spend, shipru: runner, usage, overnight },
      at,
    );
  },
  data: async (records, at, log) => {
    const [found, parts] = await Promise.all([
      recent(records, 'data', at, () => feeds(records.s3), SLOW_MS),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
    ]);
    log('data', {
      feeds: found.feeds.length,
      missed: found.feeds.filter((feed) => !feed.met).length,
      days: found.history.length,
    });
    return data(found, components(parts, ['Data'], at), at);
  },
  priorities: async (records, at, log) => {
    const found = await recent(records, 'priorities', at, () => goals(records.s3));
    log('priorities', { read: found.problem === undefined });
    return priorities(found, at);
  },
  sprints: async (records, at, log) => {
    const found = await recent(records, 'plan', at, () => tracks(records.s3));
    log('sprints', { read: Object.keys(found.sprints ?? {}).length > 0 });
    return sprints(found.sprints ?? {}, at, found.week);
  },
  plan: async (records, at, log) => {
    const found = await recent(records, 'plan', at, () => tracks(records.s3));
    log('plan', { read: found.problem === undefined });
    return plan(found, at);
  },
  work: async (records, at, log, query) => {
    const found = await sharedWork(records, at);
    // One card's path, opened from the board.
    const item = itemKey(query.get('item'));
    if (item !== undefined) {
      query.delete('track');
      const paths = await recent(records, 'paths', at, () => moves(records.s3));
      log('path', { read: Object.keys(paths).length > 0 });
      return path(paths, found.ledger, found.shipru, item, at);
    }
    const who = holder(query.get('who'));
    log('work', { sources: Object.values(found).filter((one) => Object.keys(one).length > 0).length, who });
    return board(found, at, who, query);
  },
  delivery: async (records, at, log) => {
    const [found, shipru] = await Promise.all([
      recent(records, 'delivery', at, () => work(records.s3)),
      sharedShipru(records, at),
    ]);
    log('delivery', { repos: found.lines.length });
    return delivery({ ...found, shipru }, at);
  },
  'morning-signal': async (records, at, log, _query, base) => {
    // The set of decision keys changes at Pacific midnight.
    const keep = pacific(at.getTime() - SHARED_MS) === pacific(at) ? SHARED_MS : 0;
    const found = await recent(
      records,
      'morning-signal',
      at,
      () => episodes(records.s3, records.podcast ?? podcast({}), at),
      keep,
    );
    log('morning-signal', { feed: found.feed !== undefined });
    return morningSignal(found, at, base !== undefined && writer(records) ? base + MODEL_PATH : undefined);
  },
  router: async (records, at, log) => {
    const [found, parts] = await Promise.all([
      recent(records, 'router', at, () => routes(records.s3)),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
    ]);
    log('router', { rows: found.rows.length });
    return router(found, components(parts, ['Router'], at), at);
  },
  wiki: async (records, at, log, query) => {
    const found = await recent(records, 'wiki', at, () => snapshot(records.s3));
    log('wiki', { read: !('problem' in found) });
    return wiki(found, at, query);
  },
  media: async (records, at, log, _query, base) => {
    const [found, ticks] = await Promise.all([
      recent(records, 'media', at, () => readings(records.s3, records.drills), SLOW_MS),
      records.ticks ? readTicks(records.ticks) : undefined,
    ]);
    const drills = 'drills' in found.drills ? found.drills : undefined;
    log('media', {
      read: found.index !== undefined,
      drills: drills?.drills.length,
      unread: drills?.unread.length,
      ticks: ticks === undefined ? 'no_setting' : 'problem' in ticks ? 'unreadable' : ticks.ticks.size,
    });
    const action = base !== undefined && ticker(records) ? base + DRILL_PATH : undefined;
    return media(found, at, ticks, action);
  },
  shipru: async (records, at, log, _query, base) => {
    const [parts, flight, ledgerShare, levels] = await Promise.all([
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
      sharedWork(records, at),
      recent(records, 'share', at, () => json(records.s3, SHARE)),
      recent(records, 'levels', at, () => json(records.s3, LEVELS)),
    ]);
    const found = flight.shipru;
    const share = shareDays(ledgerShare, at);
    log('shipru', { read: Object.keys(found).length > 0, share: !share.problem });
    const source = switcher(records);
    const form =
      base !== undefined && source
        ? { action: base + SWITCHES_PATH, changes: await changes(source.folder) }
        : undefined;
    return shipru(found, slice(flight, 'Shipru', at), components(parts, ['Shipru'], at), at, share, form, levels);
  },
  platform: async (records, at, log) => {
    const [found, parts] = await Promise.all([
      box(
        records.s3,
        recent(records, 'platform', at, () => readShared(records.s3)),
      ),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
    ]);
    log('platform', {
      units: found.units.length,
      failed: found.units.filter((row) => row.active_state === 'failed').length,
    });
    return platform(found, components(parts, ['Platform'], at), at, `<h2>Console changes</h2>${changeLog(LOG)}`);
  },
  'back-office': async (records, at, log, query) => {
    for (const key of [...query.keys()]) query.delete(key);
    const found = await recent(records, 'back-office', at, () => waitingReviews(records.trading));
    log('back-office', { read: !('problem' in found) });
    return backOffice(found, at);
  },
  models: async (records, at, log) => {
    const [found, runner, pages] = await Promise.all([
      recent(records, 'router', at, () => routes(records.s3)),
      sharedShipru(records, at),
      recent(records, 'wiki', at, () => snapshot(records.s3)),
    ]);
    log('models', {
      rows: found.rows.length,
      shipru: Object.keys(runner).length > 0,
      wiki: !('problem' in pages),
    });
    return models(found, runner, pages, at);
  },
  resources: async (records, at, log) => {
    live ??= reader(log);
    const [found, usage, spend, runner, calls, now] = await Promise.all([
      box(
        records.s3,
        recent(records, 'platform', at, () => readShared(records.s3)),
      ),
      recent(records, 'usage', at, () => meters(records.s3)),
      recent(records, 'costs', at, () => ledger(records.s3)),
      sharedShipru(records, at),
      recent(records, 'router', at, () => routes(records.s3)),
      live(),
    ]);
    log('resources', { units: found.units.length, meters: usage.length });
    // Judged when the page is written, not when the request began: a reading must still be young then.
    return resources(
      {
        box: found,
        meters: usage,
        minutes: spend.minutes,
        shipru: runner,
        usage: calls,
        owners: process.env.CONSOLE_RESOURCE_OWNERS,
        live: now,
      },
      new Date(),
    );
  },
  costs: async (records, at, log) => {
    const found = await recent(records, 'costs', at, () => ledger(records.s3));
    log('costs', { read: found.problem === undefined });
    return costs(found, at);
  },
  crucible: async (records, at, log) => {
    const [found, parts, beside] = await Promise.all([
      recent(records, 'crucible', at, () => trading(records.s3, records.trading)),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
      recent(records, 'rebuild', at, () => rebuild(records.s3)),
    ]);
    log('crucible', { problems: found.problems.length, checks: found.reconciliations.length });
    const below = section(beside, at) + components(parts, ['Crucible'], at);
    return crucible(found, below, at, records.nameLimitPct);
  },
};
for (const agent of AGENTS) {
  const { slug, title } = agent;
  OWN[slug] = async (records, at, log) => {
    const [found, parts] = await Promise.all([
      recent(records, slug, at, () => agentRead(records.s3, agent)),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
    ]);
    const who = holder(slug);
    const work = who ? slice(await sharedWork(records, at), who, at) : '';
    log(slug, { checks: found.checks.length, calls: found.usage.length });
    return agentPage(agent, found, components(parts, [title], at), at, work);
  };
}
/** Pages that Home replaced, and the retired Praxis pages: their saved links land on Home. */
const MOVED = new Set(['now', 'actions', 'praxis', 'compare']);
const REFRESH_MS = 60_000;

/** Keep unsent edits on refresh while removing changed or stale forms. */
const keepForms = (failure: string) => `
// Compare the server markup, not live markup, which changes when details open.
const markup = new WeakMap();
for (const child of own.children) markup.set(child, child.outerHTML);
function update(body) {
  if (!body) {
    own.innerHTML = '<p class="problem">${failure}</p>';
    return;
  }
  const template = document.createElement('template');
  template.innerHTML = body;
  const old = new Map();
  for (const child of own.children) {
    const key = markup.get(child);
    if (!old.has(key)) old.set(key, []);
    old.get(key).push(child);
  }
  const next = Array.from(template.content.children, child => {
    const key = child.outerHTML;
    const kept = old.get(key)?.shift();
    if (kept) return kept;
    markup.set(child, key);
    return child;
  });
  for (const unused of old.values()) for (const child of unused) child.remove();
  let before = null;
  for (const child of next.reverse()) {
    // Move siblings around the focused row, not the row itself: re-inserting it blurs the control.
    if (!child.contains(document.activeElement) && (child.parentNode !== own || child.nextElementSibling !== before)) {
      own.insertBefore(child, before);
    }
    before = child;
  }
}
`;

const keepContent = `
let last = new Date(), problem;
function update(body) {
  if (!body) {
    if (!problem) {
      problem = document.createElement('p');
      problem.className = 'problem';
      problem.textContent = 'This page could not refresh since ' + last.toTimeString().slice(0,5) + '. What it shows may be old.';
      own.before(problem);
    }
    return;
  }
  // What the reader has open stays open.
  const open = [...own.querySelectorAll('details[id][open]')].map(({id}) => id);
  own.innerHTML = body;
  for (const id of open) document.getElementById(id)?.setAttribute('open','');
  last = new Date();
  problem?.remove();
  problem = undefined;
}
`;

function writer(records: Records) {
  const source = records.podcast;
  if (records.s3 && source?.models && source.store?.put && source.authorize && !source.missing.length)
    return { authorize: source.authorize, models: source.models, put: source.store.put.bind(source.store) };
}

/** The sign-in check is the one Morning Signal's form uses, so the Access keys are held once. */
function switcher({ switches: folder, podcast, s3, sources }: Records) {
  if (folder && podcast?.authorize && s3 && sources.shipru)
    return { folder, authorize: podcast.authorize, s3, record: sources.shipru };
}

/** Ticks need the sign-in check and the ticks file; the check is Morning Signal's, so the Access keys are held once. */
function ticker({ ticks: path, podcast }: Records) {
  if (path && podcast?.authorize) return { path, authorize: podcast.authorize };
}

async function tickDrill(request: IncomingMessage, response: ServerResponse, log: Log, base: string, records: Records) {
  let number: number | undefined;
  function refuse(reason: string, status = 403) {
    log('drill-tick', { outcome: status === 502 ? 'failed' : 'refused', reason, number });
    response.writeHead(status).end(reason);
  }
  const source = ticker(records);
  if (!source) return refuse('config');
  const body = await formBody(request, 1024).catch(() => undefined);
  const token = request.headers['cf-access-jwt-assertion'];
  const result = await source.authorize(request.headers.origin, typeof token === 'string' ? token : undefined);
  if ('reason' in result) return refuse(result.reason);
  const fields = new URLSearchParams(body ?? '');
  const given = fields.get('number') ?? '';
  const reviewed = fields.get('reviewed');
  if (!/^\d{1,6}$/.test(given) || (reviewed !== 'yes' && reviewed !== 'no')) return refuse('bad_form', 400);
  number = Number(given);
  const found = await recent(records, 'media', new Date(), () => readings(records.s3, records.drills), SLOW_MS);
  let outcome: Awaited<ReturnType<typeof tick>>;
  try {
    outcome = await tick(source.path, found.drills, number, reviewed === 'yes', result.email, new Date());
  } catch {
    return refuse('write', 502);
  }
  if (outcome === 'unknown_drill') return refuse(outcome, 400);
  if (outcome === 'unreadable') return refuse('ticks_unreadable', 409);
  log('drill-tick', { outcome: 'saved', number, reviewed: reviewed === 'yes' });
  response.writeHead(303, { location: `${base}/p/media` }).end();
}

async function formBody(request: IncomingMessage, limit: number) {
  const type = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return;
    chunks.push(chunk);
  }
  const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  return body.startsWith('?') ? undefined : body;
}

async function submitted(request: IncomingMessage) {
  const body = await formBody(request, 1024);
  if (body === undefined || body.includes('&')) return;
  return new URLSearchParams(body).get('model');
}

async function pickModel(request: IncomingMessage, response: ServerResponse, log: Log, base: string, records: Records) {
  // Only a known model id may reach the log.
  let model: string | null = null;
  function refuse(reason: string, status = 403) {
    log('morning-signal-model', { outcome: status === 502 ? 'failed' : 'refused', reason, model });
    response.writeHead(status).end(reason);
  }
  const source = writer(records);
  if (!source) return refuse('config');
  const id = await submitted(request).catch(() => undefined);
  const token = request.headers['cf-access-jwt-assertion'];
  const result = await source.authorize(request.headers.origin, typeof token === 'string' ? token : undefined);
  if ('reason' in result) return refuse(result.reason);
  if (!id) return refuse('bad_form', 400);
  const list = await json(records.s3, source.models);
  const names = choices(list, new Date());
  if (!names) return refuse('model_list');
  if (!names.get(id)) return refuse('unknown_model', 400);
  model = id;
  try {
    await source.put(SETTING, JSON.stringify({ model, by: result.email, at: new Date().toISOString() }));
  } catch {
    return refuse('put', 502);
  }
  shared.get(records)?.delete('morning-signal');
  log('morning-signal-model', { outcome: 'saved', model });
  response.writeHead(303, { location: `${base}/p/morning-signal` }).end();
}

async function pickSwitches(
  request: IncomingMessage,
  response: ServerResponse,
  log: Log,
  base: string,
  records: Records,
) {
  function refuse(reason: string, status = 403) {
    log('shipru-switches', { outcome: status === 502 ? 'failed' : 'refused', reason });
    response.writeHead(status).end(reason);
  }
  const source = switcher(records);
  if (!source) return refuse('config');
  // Room for a name in every place.
  const body = await formBody(request, 16_384).catch(() => undefined);
  const token = request.headers['cf-access-jwt-assertion'];
  const result = await source.authorize(request.headers.origin, typeof token === 'string' ? token : undefined);
  if ('reason' in result) return refuse(result.reason);
  if (!body) return refuse('bad_form', 400);
  const found = await json(source.s3, source.record);
  const now = new Date();
  const { value } = fresh(found, now, SHIPRU_MAX_MS, 'Shipru record', { rows: 'list' });
  const chosen = choose(list(value.rows), new URLSearchParams(body), now);
  if ('reason' in chosen) return refuse(chosen.reason, chosen.reason === 'settings_row' ? 403 : 400);
  let recorded: boolean;
  try {
    recorded = await save(source.folder, { ...chosen.choice, by: result.email, at: now.toISOString() });
  } catch {
    return refuse('write', 502);
  }
  log('shipru-switches', {
    outcome: 'saved',
    reason: !recorded ? 'history_write_failed' : 'parallel' in chosen.choice ? 'chosen' : 'defaults',
  });
  response.writeHead(303, { location: `${base}/p/shipru` }).end();
}

async function answer(
  request: IncomingMessage,
  response: ServerResponse,
  log: Log,
  base: string,
  records: Records,
): Promise<void> {
  // The proxy passes the full path, base included.
  const [full = '/', search = ''] = (request.url ?? '/').split('?', 2);
  const url = full.startsWith(`${base}/`) ? full.slice(base.length) : full === base ? '/' : undefined;
  const query = new URLSearchParams(search);
  if (url === undefined) return void response.writeHead(404).end('No such page');
  const method = request.method ?? 'GET';
  if (method === 'POST' && url === MODEL_PATH) return pickModel(request, response, log, base, records);
  if (method === 'POST' && url === SWITCHES_PATH) return pickSwitches(request, response, log, base, records);
  if (method === 'POST' && url === DRILL_PATH) return tickDrill(request, response, log, base, records);
  if (method !== 'GET' && method !== 'HEAD') return void response.writeHead(405).end('Method not allowed');
  if (url === '/') return void response.writeHead(302, { location: `${base}/p/home` }).end();
  if (url === '/healthz') return void response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  // An own page's content alone, which the open page asks for once a minute.
  const part = /^\/own\/([a-z0-9-]+)$/.exec(url)?.[1];
  if (part !== undefined) {
    const build = Object.hasOwn(OWN, part) ? OWN[part] : undefined;
    if (build === undefined) return void response.writeHead(404).end('No such page');
    return void response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(await build(records, new Date(), log, query, base));
  }
  // Each page as plain text, for a reader who cannot open the console; /text lists the pages, one slug a line.
  if (url === '/text')
    return void response
      .writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      .end(`${MENU.items.map((item) => item.slug).join('\n')}\n`);
  const view = /^\/(text|tiles)\/([a-z0-9-]+)$/.exec(url);
  if (view?.[2] !== undefined) {
    const [, format, slug] = view;
    const build = Object.hasOwn(OWN, slug) ? OWN[slug] : undefined;
    if (build === undefined) return void response.writeHead(404).end('No such page');
    const at = new Date();
    const content = await build(records, at, log, query);
    if (format === 'tiles') {
      const body = JSON.stringify(tiles(content));
      return void response
        .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(body);
    }
    const title = MENU.items.find((item) => item.slug === slug)?.title ?? slug;
    const body = `# ${title}\nRead ${at.toISOString()}\n\n${text(content)}`;
    return void response
      .writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      .end(body);
  }
  const slug = /^\/p\/([a-z0-9-]+)$/.exec(url)?.[1];
  if (slug === undefined) return void response.writeHead(404).end('No such page');
  if (MOVED.has(slug)) return void response.writeHead(301, { location: `${base}/p/home` }).end();
  const build = Object.hasOwn(OWN, slug) ? OWN[slug] : undefined;
  const content = await build?.(records, new Date(), log, query, base);
  const current = MENU.items.find((item) => item.slug === slug);
  let own: string | undefined;
  if (content !== undefined) {
    // Re-encode the view after the page has dropped any filters it cannot use.
    const view = query.size ? `?${query}` : '';
    const url = JSON.stringify(`${base}/own/${slug}${view}`);
    const failure =
      slug === 'back-office'
        ? 'Back office could not refresh. Decisions are unavailable.'
        : slug === 'morning-signal'
          ? 'Morning Signal could not refresh. Model selection is unavailable.'
          : slug === 'shipru' && switcher(records)
            ? 'Shipru could not refresh. Its settings cannot be changed.'
            : slug === 'resources'
              ? 'Resources could not refresh. The server figures are as of the times shown.'
              : undefined;
    // Resources refreshes as often as the server is read, so its server figures keep up.
    const every = slug === 'resources' ? EVERY_MS : REFRESH_MS;
    const script = `{const own=document.getElementById('own');
${failure ? keepForms(failure) : keepContent}
let requested = 0, applied = 0;
setInterval(async()=>{
  // Without a native timeout, expire an unanswered read at the next tick.
  const timed = globalThis.AbortSignal?.timeout;
  if (!timed && requested > applied) {
    applied = requested;
    update();
  }
  const request = ++requested;
  let body;
  try {
    const response = timed
      ? await fetch(${url}, {signal: AbortSignal.timeout(${every})})
      : await fetch(${url});
    if (response.ok && !response.redirected) body = await response.text();
  } catch {}
  if (request <= applied) return;
  applied = request;
  update(body);
},${every})}`;
    own = `<section id="own">${content}</section><script>${script}</script>`;
  }
  const status = current !== undefined ? 200 : 404;
  response
    .writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    .end(render(MENU, current, base, own));
}

/** The server. The caller gives it a logger, the base path and where the records are, so a test can run it. */
export function serve(log: Log, base = '', records: Records = { sources: {} }): Server {
  for (const setting of records.podcast?.invalid ?? []) log('setting_invalid', { setting });
  return createServer((request, response) => {
    answer(request, response, log, base, records).catch((error: unknown) => {
      log('failed', { error: error instanceof Error ? error.name : 'unknown' });
      if (!response.headersSent) response.writeHead(500).end('The page could not be built.');
    });
  });
}

// Node resolves links in the entry file's path, so the host's path through its release links names this same file.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const run = randomUUID();
  const log: Log = (event, fields) =>
    void process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), run, event, ...fields })}\n`);
  const port = Number(process.env.CONSOLE_SHELL_PORT);
  const base = process.env.CONSOLE_BASE_PATH ?? '';
  if (!Number.isInteger(port) || port <= 0) {
    log('failed', { error: 'CONSOLE_SHELL_PORT must be set' });
    process.exitCode = 1;
  } else if (!BASE_PATH.test(base)) {
    log('failed', { error: 'CONSOLE_BASE_PATH must be empty or like /next' });
    process.exitCode = 1;
  } else {
    const { CONSOLE_RECORDS_BUCKET: name, CONSOLE_RECORDS_REGION: region } = process.env;
    const sources: Records['sources'] = {};
    if (process.env.CONSOLE_NOW_SHIPRU) sources.shipru = process.env.CONSOLE_NOW_SHIPRU;
    const records: Records = name && region ? { s3: bucket(name, region), sources } : { sources };
    records.podcast = podcast(process.env);
    const switches = process.env.CONSOLE_SHIPRU_SWITCHES?.trim();
    if (switches) records.switches = switches;
    const tradingBucket = process.env.CONSOLE_TRADING_BUCKET;
    if (tradingBucket && region) records.trading = bucket(tradingBucket, region);
    if (process.env.CONSOLE_ACTIONS_CHECK) records.asks = process.env.CONSOLE_ACTIONS_CHECK;
    if (process.env.CONSOLE_COMPONENTS_CHECK) records.components = process.env.CONSOLE_COMPONENTS_CHECK;
    if (process.env.CONSOLE_DRILLS) records.drills = process.env.CONSOLE_DRILLS;
    const ticks = process.env.CONSOLE_DRILL_TICKS?.trim();
    if (ticks) records.ticks = ticks;
    const limit = Number(process.env.CONSOLE_NAME_LIMIT_PCT);
    if (process.env.CONSOLE_NAME_LIMIT_PCT && Number.isFinite(limit) && limit > 0) records.nameLimitPct = limit;
    serve(log, base, records).listen(port, '127.0.0.1', () => log('listening', { port, base }));
  }
}
