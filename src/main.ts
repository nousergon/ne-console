import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { asks } from './actions.ts';
import { type Fetch, menu } from './menu.ts';
import { judge, read, type Sources, table } from './now.ts';
import { html, render } from './page.ts';
import { products } from './products.ts';
import { record } from './record.ts';
import { bucket, type S3 } from './s3.ts';

export type Log = (event: string, fields?: Record<string, unknown>) => void;
/** The header the sign-in proxy adds. It is passed on, so Grafana sees the same person. */
export const IDENTITY = 'cf-access-jwt-assertion';
const TIMEOUT_MS = 5_000;
/** The path the console is served under on its host, such as `/next`; empty at the root. */
export const BASE_PATH = /^(\/[a-z0-9-]+)*$/;
/** Where the shell's own pages read their records: deployment facts, from the environment. */
export type Records = { s3?: S3; sources: Sources; asks?: string; components?: string };
/** Reads of the records are shared for this long, so open pages and reloads don't multiply them. */
const SHARED_MS = 30_000;
const shared = new WeakMap<Records, Map<string, { at: number; found: Promise<unknown> }>>();
function recent<T>(records: Records, name: string, at: Date, read: () => Promise<T>): Promise<T> {
  const mine = shared.get(records) ?? new Map<string, { at: number; found: Promise<unknown> }>();
  shared.set(records, mine);
  const last = mine.get(name);
  if (last && at.getTime() - last.at <= SHARED_MS) return last.found as Promise<T>;
  const found = read();
  mine.set(name, { at: at.getTime(), found });
  return found;
}
/** The shell's own pages: each reads its records in S3, never Grafana or the database. */
const OWN: Record<string, (records: Records, at: Date, log: Log) => Promise<string>> = {
  home: async (records, at, log) => {
    const [running, waiting, parts] = await Promise.all([
      recent(records, 'now', at, () => read(records.s3, records.sources, at)),
      recent(records, 'asks', at, () => record(records.s3, records.asks, 'list of asks')),
      recent(records, 'components', at, () => record(records.s3, records.components, 'table of components')),
    ]);
    const found = judge(running, at);
    log('home', {
      asks: waiting.rows.length,
      components: parts.rows.length,
      lines: found.length,
      unknown: found.filter((line) => line.state === 'Unknown').length,
    });
    const part = (title: string, body: string): string => `<h2>${html(title)}</h2>${body}`;
    return [
      part('Waiting on you', asks(waiting, at)),
      part('Working now', table(found, at)),
      part('Products', products(parts, at)),
    ].join('');
  },
};
/** Pages that Home replaced: their saved links land on Home. */
const MOVED = new Set(['now', 'actions']);
const REFRESH_MS = 60_000;

/** A Fetch that asks Grafana with the identity of the request being answered. */
export function grafana(base: string, request: IncomingMessage): Fetch {
  return async (path, body) => {
    const identity = request.headers[IDENTITY];
    const headers: Record<string, string> = { accept: 'application/json' };
    if (typeof identity === 'string') headers[IDENTITY] = identity;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const answer = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!answer.ok) throw new Error(`grafana answered ${answer.status}`);
    return answer.json();
  };
}

async function answer(
  request: IncomingMessage,
  response: ServerResponse,
  ask: Fetch,
  log: Log,
  base: string,
  records: Records,
): Promise<void> {
  // The proxy passes the full path, base included.
  const full = request.url ?? '/';
  const url = full.startsWith(`${base}/`) ? full.slice(base.length) : full === base ? '/' : undefined;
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
      .end(await build(records, new Date(), log));
  }
  const slug = /^\/p\/([a-z0-9-]+)$/.exec(url)?.[1];
  if (slug === undefined) return void response.writeHead(404).end('No such page');
  if (MOVED.has(slug)) return void response.writeHead(301, { location: `${base}/p/home` }).end();
  // An own page's records are read beside the menu, never after it: they don't wait on Grafana.
  const build = Object.hasOwn(OWN, slug) ? OWN[slug] : undefined;
  const [found, content] = await Promise.all([menu(ask), build?.(records, new Date(), log)]);
  for (const problem of found.problems) log('menu_problem', { problem });
  const current = found.items.find((item) => item.slug === slug);
  let own: string | undefined;
  if (content !== undefined) {
    const script = `setInterval(async()=>{try{const a=await fetch(${JSON.stringify(`${base}/own/${slug}`)});if(a.ok)document.getElementById('own').innerHTML=await a.text()}catch{}},${REFRESH_MS})`;
    own = `<section id="own">${content}</section><script>${script}</script>`;
  }
  // A saved link whose part of the menu could not be read shows that part's problem, not a bare "not found".
  const status = current !== undefined ? 200 : found.problems.length ? 503 : 404;
  response
    .writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    .end(render(found, current, base, own));
}

/** The server. The caller gives it Grafana's internal address, a logger and the base path, so a test can run it. */
export function serve(
  grafanaBase: string,
  log: Log,
  ask = (request: IncomingMessage) => grafana(grafanaBase, request),
  base = '',
  records: Records = { sources: {} },
): Server {
  return createServer((request, response) => {
    answer(request, response, ask(request), log, base, records).catch((error: unknown) => {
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
  const grafanaBase = process.env.CONSOLE_GRAFANA_INTERNAL_URL;
  const base = process.env.CONSOLE_BASE_PATH ?? '';
  if (!Number.isInteger(port) || port <= 0 || !grafanaBase) {
    log('failed', { error: 'CONSOLE_SHELL_PORT and CONSOLE_GRAFANA_INTERNAL_URL must be set' });
    process.exitCode = 1;
  } else if (!BASE_PATH.test(base)) {
    log('failed', { error: 'CONSOLE_BASE_PATH must be empty or like /next' });
    process.exitCode = 1;
  } else {
    const { CONSOLE_RECORDS_BUCKET: name, CONSOLE_RECORDS_REGION: region } = process.env;
    const sources: Sources = {};
    if (process.env.CONSOLE_NOW_PRAXIS_RUNS) sources.praxisRuns = process.env.CONSOLE_NOW_PRAXIS_RUNS;
    if (process.env.CONSOLE_NOW_SHIPRU) sources.shipru = process.env.CONSOLE_NOW_SHIPRU;
    const records: Records = name && region ? { s3: bucket(name, region), sources } : { sources };
    if (process.env.CONSOLE_ACTIONS_CHECK) records.asks = process.env.CONSOLE_ACTIONS_CHECK;
    if (process.env.CONSOLE_COMPONENTS_CHECK) records.components = process.env.CONSOLE_COMPONENTS_CHECK;
    serve(grafanaBase, log, undefined, base, records).listen(port, '127.0.0.1', () => log('listening', { port, base }));
  }
}
