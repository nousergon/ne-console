import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { type Fetch, menu } from './menu.ts';
import { render } from './page.ts';

export type Log = (event: string, fields?: Record<string, unknown>) => void;
/** The header the sign-in proxy adds. It is passed on, so Grafana sees the same person. */
export const IDENTITY = 'cf-access-jwt-assertion';
const TIMEOUT_MS = 5_000;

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

async function answer(request: IncomingMessage, response: ServerResponse, ask: Fetch, log: Log): Promise<void> {
  const url = request.url ?? '/';
  if (url === '/') return void response.writeHead(302, { location: '/p/home' }).end();
  if (url === '/healthz') return void response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
  const slug = /^\/p\/([a-z0-9-]+)$/.exec(url)?.[1];
  if (slug === undefined) return void response.writeHead(404).end('No such page');
  const found = await menu(ask);
  for (const problem of found.problems) log('menu_problem', { problem });
  const current = found.items.find((item) => item.slug === slug);
  // A saved link whose part of the menu could not be read shows that part's problem, not a bare "not found".
  const status = current !== undefined ? 200 : found.problems.length ? 503 : 404;
  response
    .writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    .end(render(found, current));
}

/** The server. The caller gives it Grafana's internal address and a logger, so a test can run it. */
export function serve(
  grafanaBase: string,
  log: Log,
  ask = (request: IncomingMessage) => grafana(grafanaBase, request),
): Server {
  return createServer((request, response) => {
    answer(request, response, ask(request), log).catch((error: unknown) => {
      log('failed', { error: error instanceof Error ? error.name : 'unknown' });
      if (!response.headersSent) response.writeHead(500).end('The page could not be built.');
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = randomUUID();
  const log: Log = (event, fields) =>
    void process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), run, event, ...fields })}\n`);
  const port = Number(process.env.CONSOLE_SHELL_PORT);
  const base = process.env.CONSOLE_GRAFANA_INTERNAL_URL;
  if (!Number.isInteger(port) || port <= 0 || !base) {
    log('failed', { error: 'CONSOLE_SHELL_PORT and CONSOLE_GRAFANA_INTERNAL_URL must be set' });
    process.exitCode = 1;
  } else {
    serve(base, log).listen(port, '127.0.0.1', () => log('listening', { port }));
  }
}
