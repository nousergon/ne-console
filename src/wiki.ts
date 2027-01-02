/** The agents' read-only wiki: one snapshot, with Markdown shown as literal text. */
import { ago, heading, verdict } from './blocks.ts';
import { html } from './page.ts';
import { clock, instant, json, object } from './record.ts';
import type { S3 } from './s3.ts';

export const SNAPSHOT = 'ops/checks/wiki/snapshot.json';
const MAX_AGE_HOURS = 3;
const INDEX = 'index.md';
const EXPERTS = 'experts/';

type Page = { path: string; name: string; description: string; updated: string; body: string };
export type Read = { commit: string; made: number; pages: Map<string, Page> } | { problem: string };

export async function read(s3: S3 | undefined): Promise<Read> {
  const found = await json(s3, SNAPSHOT);
  const fail = (why: string): Read => ({ problem: `The wiki is not known: ${why}.` });
  if (!Object.keys(found).length) return fail('the snapshot could not be read');
  if (found.schema !== 1) return fail('unsupported snapshot schema');
  const made = instant(found.generated_at);
  const commit = found.commit;
  if (made === undefined || instant(found.committed_at) === undefined) return fail('the snapshot has an invalid time');
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(commit) || !Array.isArray(found.pages))
    return fail('the snapshot has invalid commit or page data');
  const pages = new Map<string, Page>();
  for (const raw of found.pages) {
    const { path, name, description, updated, body } = object(raw);
    if (
      typeof path !== 'string' ||
      !path.isWellFormed() ||
      path.split('/').some((part) => !part || part === '.' || part === '..') ||
      pages.has(path) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof description !== 'string' ||
      typeof updated !== 'string' ||
      typeof body !== 'string' ||
      !body.isWellFormed()
    )
      return fail('the snapshot has an invalid or duplicate page');
    pages.set(path, { path, name, description, updated, body });
  }
  if (!pages.has(INDEX)) return fail('the snapshot has no shared index');
  return { commit, made, pages };
}

const link = (key: 'page' | 'agent', value: string, name: string): string =>
  `<a href="?${html(new URLSearchParams([[key, value]]).toString())}">${html(name)}</a>`;
const list = (items: string[]): string => `<ul>${items.map((one) => `<li>${one}</li>`).join('')}</ul>`;
const links = (pages: Page[]): string =>
  list(
    pages.map(
      ({ path, name, description, updated }) =>
        `${link('page', path, name)} (${html(path)})${description ? ` — ${html(description)}` : ''}${updated ? ` — Updated ${html(updated)}` : ''}`,
    ),
  );
/** A page's text as it was written. HTML strips the first newline after <pre>, so supply one for the body's own. */
export const literal = (page: Page): string => `<pre>\n${html(page.body).replace(/\r/g, '&#13;')}</pre>`;
const body = (page: Page): string => heading(page.name) + literal(page);

/** Why a snapshot made at this time can't be trusted now, if it can't. */
export function late(made: number, now: Date): string | undefined {
  const age = now.getTime() - made;
  if (age < 0) return 'the snapshot time is in the future';
  return age > MAX_AGE_HOURS * 3_600_000 ? `the snapshot is older than ${MAX_AGE_HOURS} hours` : undefined;
}

export function page(found: Read, now: Date, query: URLSearchParams): string {
  const askedPage = query.get('page');
  const askedAgent = query.get('agent');
  // The refresh script must never receive unverified values (or unrelated query parameters).
  for (const key of [...query.keys()]) query.delete(key);
  // Keep an unmatched view on its fixed reason when it refreshes, rather than switching it to the shared index.
  const key = askedPage !== null ? 'page' : askedAgent !== null ? 'agent' : undefined;
  if (key) query.set(key, '');
  if ('problem' in found) return verdict(found.problem, 'unknown');

  const made = new Date(found.made);
  const age = now.getTime() - found.made;
  const old = late(found.made, now);
  const when = age < 0 ? 'in the future' : ago(made.toISOString(), now);
  const top = verdict(
    `Snapshot of ${found.commit.slice(0, 7)} made ${clock(made)}, ${when}.${old ? ` Out of date: ${old}.` : ''}`,
    old ? 'unknown' : 'plain',
  );

  if (askedPage !== null) {
    const selected = found.pages.get(askedPage);
    if (!selected) return `${top}<p>The page is not in the snapshot.</p>`;
    query.set('page', selected.path);
    return `${top}${body(selected)}`;
  }

  const shared: Page[] = [];
  const agents = new Map<string, Page[]>();
  for (const one of found.pages.values()) {
    if (!one.path.startsWith(EXPERTS)) shared.push(one);
    else {
      const [name, file] = one.path.slice(EXPERTS.length).split('/', 2);
      if (!name || !file) continue;
      const pages = agents.get(name) ?? [];
      pages.push(one);
      agents.set(name, pages);
    }
  }
  if (askedAgent !== null) {
    const pages = agents.get(askedAgent);
    const opening = found.pages.get(`${EXPERTS}${askedAgent}/${INDEX}`) ?? pages?.[0];
    if (!pages || !opening) return `${top}<p>The agent is not in the snapshot.</p>`;
    query.set('agent', askedAgent);
    return `${top}${body(opening)}${heading('Pages')}${links(pages)}`;
  }
  return `${top}${heading('Shared pages')}${links(shared)}${heading('Agents')}${list([...agents.keys()].map((name) => link('agent', name, name)))}`;
}
