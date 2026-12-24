import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { type Fetch, menu } from './menu.ts';
import { type Line, lines, type Sources, table } from './now.ts';
import { render } from './page.ts';
import { bucket, type S3 } from './s3.ts';

export type Log = (event: string, fields?: Record<string, unknown>) => void;
/** The header the sign-in proxy adds. It is passed on, so Grafana sees the same person. */
export const IDENTITY = 'cf-access-jwt-assertion';
const TIMEOUT_MS = 5_000;
/** The path the console is served under on its host, such as `/next`; empty at the root. */
export const BASE_PATH = /^(\/[a-z0-9-]+)*$/;
/** Where the Now page reads the runners' records: a deployment fact, from the environment. */
export type Records = { s3?: S3; sources: Sources };
/** Reads of the runners' records are shared for this long, so open pages and reloads don't multiply them. */
const SHARED_MS = 30_000;
const shared = new WeakMap<Records, { at: number; found: Promise<Line[]> }>();
function recent(records: Records, at: Date): Promise<Line[]> {
  const last = shared.get(records);
  if (last && at.getTime() - last.at <= SHARED_MS) return last.found;
  const found = lines(records.s3, records.sources, at);
  shared.set(records, { at: at.getTime(), found });
  return found;
}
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
  // The Now page's table alone, which the open page asks for once a minute: it reads S3, never the database.
  if (url === '/now/table') {
    const at = new Date();
    const found = await recent(records, at);
    log('now', { lines: found.length, unknown: found.filter((line) => line.state === 'Unknown').length });
    return void response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(table(found, at));
  }
  const slug = /^\/p\/([a-z0-9-]+)$/.exec(url)?.[1];
  if (slug === undefined) return void response.writeHead(404).end('No such page');
  const found = await menu(ask);
  for (const problem of found.problems) log('menu_problem', { problem });
  const current = found.items.find((item) => item.slug === slug);
  let own: string | undefined;
  if (slug === 'now') {
    const at = new Date();
    const script = `setInterval(async()=>{try{const a=await fetch(${JSON.stringify(`${base}/now/table`)});if(a.ok)document.getElementById('now').innerHTML=await a.text()}catch{}},${REFRESH_MS})`;
    own = `<section id="now">${table(await recent(records, at), at)}</section><script>${script}</script>`;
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
    const { CONSOLE_NOW_BUCKET: name, CONSOLE_NOW_REGION: region } = process.env;
    const sources: Sources = {};
    if (process.env.CONSOLE_NOW_PRAXIS_RUNS) sources.praxisRuns = process.env.CONSOLE_NOW_PRAXIS_RUNS;
    if (process.env.CONSOLE_NOW_SHIPRU) sources.shipru = process.env.CONSOLE_NOW_SHIPRU;
    const records: Records = name && region ? { s3: bucket(name, region), sources } : { sources };
    serve(grafanaBase, log, undefined, base, records).listen(port, '127.0.0.1', () => log('listening', { port, base }));
  }
}
