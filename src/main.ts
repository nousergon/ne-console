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
import { page as media, read as readings } from './media.ts';
import { MENU } from './menu.ts';
import { read as episodes, page as morningSignal, type Config as Podcast, config as podcast } from './morningsignal.ts';
import { judge, read, type Sources } from './now.ts';
import { read as nightly } from './overnight.ts';
import { render } from './page.ts';
import { itemKey, read as moves, page as path } from './path.ts';
import { page as plan, read as tracks } from './plan.ts';
import { read as box, page as platform, readShared } from './platform.ts';
import { read as goals, page as priorities } from './priorities.ts';
import { components } from './products.ts';
import { json, record } from './record.ts';
import { page as router, read as routes } from './router.ts';
import { bucket, type S3 } from './s3.ts';
import { SHARE, shareDays, page as shipru } from './shipru.ts';
import { SPRINTS, page as sprints } from './sprints.ts';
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
  sources: Sources;
  asks?: string;
  components?: string;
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
/** The pages: each reads its records in S3, never the database. */
export const OWN: Record<string, (records: Records, at: Date, log: Log, query: URLSearchParams) => Promise<string>> = {
  home: async (records, at, log) => {
    const [running, waiting, parts, trades, spend, runner, usage, overnight] = await Promise.all([
      recent(records, 'now', at, () => read(records.s3, records.sources)),
      recent(records, 'asks', at, () => record(records.s3, records.asks, 'list of asks')),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
      recent(records, 'crucible', at, () => trading(records.s3, records.trading)),
      recent(records, 'costs', at, () => ledger(records.s3)),
      recent(records, 'shipru', at, () => json(records.s3, records.sources.shipru)),
      recent(records, 'usage', at, () => meters(records.s3)),
      recent(records, 'overnight', at, () => nightly(records.s3)),
    ]);
    const lines = judge(running, at, merges(waiting, at));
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
    const found = await recent(records, 'sprints', at, () => json(records.s3, SPRINTS));
    log('sprints', { read: Object.keys(found).length > 0 });
    return sprints(found, at);
  },
  plan: async (records, at, log) => {
    const found = await recent(records, 'plan', at, () => tracks(records.s3));
    log('plan', { read: found.problem === undefined });
    return plan(found, at);
  },
  work: async (records, at, log, query) => {
    const found = await recent(records, 'work', at, () => inFlight(records.s3, records.sources.shipru));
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
      recent(records, 'shipru', at, () => json(records.s3, records.sources.shipru)),
    ]);
    log('delivery', { repos: found.lines.length });
    return delivery({ ...found, shipru }, at);
  },
  'morning-signal': async (records, at, log) => {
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
    return morningSignal(found, at);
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
  media: async (records, at, log) => {
    const found = await recent(records, 'media', at, () => readings(records.s3), SLOW_MS);
    log('media', { read: found.index !== undefined });
    return media(found, at);
  },
  shipru: async (records, at, log) => {
    const [found, parts, flight, ledgerShare] = await Promise.all([
      recent(records, 'shipru', at, () => json(records.s3, records.sources.shipru)),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
      recent(records, 'work', at, () => inFlight(records.s3, records.sources.shipru)),
      recent(records, 'share', at, () => json(records.s3, SHARE)),
    ]);
    const share = shareDays(ledgerShare, at);
    log('shipru', { read: Object.keys(found).length > 0, share: !share.problem });
    return shipru(found, slice(flight, 'Shipru', at), components(parts, ['Shipru'], at), at, share);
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
  costs: async (records, at, log) => {
    const found = await recent(records, 'costs', at, () => ledger(records.s3));
    log('costs', { read: found.problem === undefined });
    return costs(found, at);
  },
  crucible: async (records, at, log) => {
    const [found, parts] = await Promise.all([
      recent(records, 'crucible', at, () => trading(records.s3, records.trading)),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
    ]);
    log('crucible', { problems: found.problems.length, checks: found.reconciliations.length });
    return crucible(found, components(parts, ['Crucible'], at), at, records.nameLimitPct);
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
    const work = who
      ? slice(await recent(records, 'work', at, () => inFlight(records.s3, records.sources.shipru)), who, at)
      : '';
    log(slug, { checks: found.checks.length, calls: found.usage.length });
    return agentPage(agent, found, components(parts, [title], at), at, work);
  };
}
/** Pages that Home replaced, and the retired Praxis pages: their saved links land on Home. */
const MOVED = new Set(['now', 'actions', 'praxis', 'compare']);
const REFRESH_MS = 60_000;

/** Reuse unchanged Back office rows, but remove forms for changed, removed or stale proposals. */
const KEEP_DECISIONS = `
let requested = 0, applied = 0;
// Compare the server markup, not live markup, which changes when details open.
const markup = new WeakMap();
for (const child of own.children) markup.set(child, child.outerHTML);
function update(request, body) {
  if (request <= applied) return;
  applied = request;
  if (!body) {
    own.innerHTML = '<p class="problem">Back office could not refresh. Decisions are unavailable.</p>';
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
  if (url === '/') return void response.writeHead(302, { location: `${base}/p/home` }).end();
  if (url === '/healthz') return void response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  // An own page's content alone, which the open page asks for once a minute.
  const part = /^\/own\/([a-z0-9-]+)$/.exec(url)?.[1];
  if (part !== undefined) {
    const build = Object.hasOwn(OWN, part) ? OWN[part] : undefined;
    if (build === undefined) return void response.writeHead(404).end('No such page');
    return void response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(await build(records, new Date(), log, query));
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
  const content = await build?.(records, new Date(), log, query);
  const current = MENU.items.find((item) => item.slug === slug);
  let own: string | undefined;
  if (content !== undefined) {
    // Re-encode the view after the page has dropped any filters it cannot use.
    const view = query.size ? `?${query}` : '';
    const url = JSON.stringify(`${base}/own/${slug}${view}`);
    const script =
      slug === 'back-office'
        ? `{const own=document.getElementById('own');${KEEP_DECISIONS}
setInterval(async()=>{
  const request=++requested;
  let body;
  try {
    const response=await fetch(${url}, {signal: AbortSignal.timeout(${REFRESH_MS})});
    if(response.ok) body=await response.text();
  } catch {}
  update(request,body);
},${REFRESH_MS})}`
        : `setInterval(async()=>{try{const a=await fetch(${url});if(a.ok)document.getElementById('own').innerHTML=await a.text()}catch{}},${REFRESH_MS})`;
    own = `<section id="own">${content}</section><script>${script}</script>`;
  }
  const status = current !== undefined ? 200 : 404;
  response
    .writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    .end(render(MENU, current, base, own));
}

/** The server. The caller gives it a logger, the base path and where the records are, so a test can run it. */
export function serve(log: Log, base = '', records: Records = { sources: {} }): Server {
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
    const sources: Sources = {};
    if (process.env.CONSOLE_NOW_SHIPRU) sources.shipru = process.env.CONSOLE_NOW_SHIPRU;
    const records: Records = name && region ? { s3: bucket(name, region), sources } : { sources };
    records.podcast = podcast(process.env);
    const tradingBucket = process.env.CONSOLE_TRADING_BUCKET;
    if (tradingBucket && region) records.trading = bucket(tradingBucket, region);
    if (process.env.CONSOLE_ACTIONS_CHECK) records.asks = process.env.CONSOLE_ACTIONS_CHECK;
    if (process.env.CONSOLE_COMPONENTS_CHECK) records.components = process.env.CONSOLE_COMPONENTS_CHECK;
    const limit = Number(process.env.CONSOLE_NAME_LIMIT_PCT);
    if (process.env.CONSOLE_NAME_LIMIT_PCT && Number.isFinite(limit) && limit > 0) records.nameLimitPct = limit;
    serve(log, base, records).listen(port, '127.0.0.1', () => log('listening', { port, base }));
  }
}
