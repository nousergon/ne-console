/**
 * The agents' wiki: one hourly snapshot from Gen's wiki unit, read-only. The shared wiki is every page outside
 * `experts/`, each agent's wiki is its folder under `experts/<agent>/`, and one page can be opened by its path. A
 * missing or unreadable snapshot says the wiki is not known, never that it is empty.
 */
import { ago, top } from './blocks.ts';
import { away, html } from './page.ts';
import { clock, type Json, json, list, missing, stale, text, time } from './record.ts';
import type { S3 } from './s3.ts';

/** The wiki snapshot's key in the records bucket, written hourly. */
export const SNAPSHOT = 'ops/checks/wiki/snapshot.json';
/** The snapshot is written hourly; past three hours it is out of date. */
const MAX_MS = 3 * 3_600_000;

export type Read = { snapshot?: Json; problem?: string };
export type View = { agent?: string; page?: string };
type WikiPage = { path: string; name: string; description: string; updated: string; body: string };
type Ctx = { page: string; paths: Map<string, WikiPage> };

/** Refuse a snapshot whose schema this console does not read, naming the schema it found. */
function schemaProblem(found: Json): string | undefined {
  if (!Object.hasOwn(found, 'schema')) return 'The wiki snapshot does not say its schema; this console reads schema 1.';
  const schema = found.schema;
  if (schema === 1) return undefined;
  if (!Number.isSafeInteger(schema)) return 'The wiki snapshot has an invalid schema. This console reads schema 1.';
  return `The wiki snapshot has schema ${schema}. This console reads schema 1.`;
}

export async function read(s3: S3 | undefined): Promise<Read> {
  const parsed = await json(s3, SNAPSHOT);
  if (Object.keys(parsed).length === 0) return { problem: 'The wiki snapshot could not be read.' };
  const schema = schemaProblem(parsed);
  if (schema !== undefined) return { problem: schema };
  return { snapshot: parsed };
}

const pageHref = (path: string): string => `?page=${encodeURIComponent(path).replace(/%2F/g, '/')}`;

/** Resolve a markdown link relative to the page it is on; only a `.md` path in the snapshot is a page link. */
function resolveLink(from: string, target: string, paths: Map<string, WikiPage>): string | undefined {
  let bare: string;
  try {
    bare = decodeURIComponent(target.split(/[?#]/)[0] ?? '');
  } catch {
    return undefined;
  }
  if (!bare.endsWith('.md') || bare.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(bare)) return undefined;
  const parts = bare.startsWith('/')
    ? bare.slice(1).split('/')
    : [...(from.includes('/') ? from.slice(0, from.lastIndexOf('/')).split('/') : []), ...bare.split('/')];
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!resolved.length) return undefined;
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  const path = resolved.join('/');
  return paths.has(path) ? path : undefined;
}

const word = /[\p{L}\p{N}_]/u;

/** Inline markdown: code, links, bold and italics; every piece of text is escaped through html(). */
function inline(source: string, ctx: Ctx): string {
  let out = '';
  let plain = '';
  const flush = (): void => {
    if (plain) {
      out += html(plain);
      plain = '';
    }
  };
  const link = (label: string, target: string): string => {
    const resolved = resolveLink(ctx.page, target, ctx.paths);
    return resolved === undefined
      ? away(target, label)
      : `<a href="${html(pageHref(resolved))}">${inline(label, ctx)}</a>`;
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? '';
    if (ch === '\\' && i + 1 < source.length && /[\\`*_[\]()#+\-.!>]/.test(source[i + 1] ?? '')) {
      plain += source[i + 1] ?? '';
      i += 2;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (source[i + run] === '`') run++;
      const marker = '`'.repeat(run);
      const end = source.indexOf(marker, i + run);
      if (end !== -1) {
        flush();
        out += `<code>${html(source.slice(i + run, end))}</code>`;
        i = end + run;
        continue;
      }
    }
    if (ch === '[') {
      const close = source.indexOf(']', i + 1);
      if (close !== -1 && source[close + 1] === '(') {
        let depth = 1;
        let end = close + 2;
        while (end < source.length && depth > 0) {
          const one = source[end];
          if (one === '(') depth++;
          else if (one === ')') depth--;
          if (depth > 0) end++;
        }
        if (depth === 0) {
          const label = source.slice(i + 1, close);
          let target = source.slice(close + 2, end).trim();
          const titled = /^(\S+)\s+["'][\s\S]*["']$/.exec(target);
          if (titled?.[1]) target = titled[1];
          flush();
          out += link(label, target);
          i = end + 1;
          continue;
        }
      }
    }
    if (ch === '*' || (ch === '_' && !word.test(source[i - 1] ?? ''))) {
      const double = source[i + 1] === ch;
      const marker = double ? ch + ch : ch;
      let end = source.indexOf(marker, i + marker.length);
      while (ch === '_' && end !== -1 && word.test(source[end + marker.length] ?? '')) {
        end = source.indexOf(marker, end + 1);
      }
      if (end > i + marker.length - 1) {
        const inner = source.slice(i + marker.length, end);
        if (inner && !inner.includes('\n')) {
          flush();
          out += double ? `<strong>${inline(inner, ctx)}</strong>` : `<em>${inline(inner, ctx)}</em>`;
          i = end + marker.length;
          continue;
        }
      }
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

/** A small markdown renderer: headings, paragraphs, lists, code, fenced blocks, bold, italics and links. */
function markdown(source: string, page: string, paths: Map<string, WikiPage>): string {
  const ctx: Ctx = { page, paths };
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const isBlockStart = (line: string): boolean =>
    /^\s*$/.test(line) ||
    /^\s*(```|~~~)/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+[.)]\s+/.test(line);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence?.[1]) {
      const marker = fence[1][0] ?? '`';
      const count = fence[1].length;
      const close = new RegExp(`^\\s*${marker}{${count},}\\s*$`);
      const body: string[] = [];
      i++;
      while (i < lines.length && !close.test(lines[i] ?? '')) {
        body.push(lines[i] ?? '');
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre><code>${html(body.join('\n'))}</code></pre>`);
      continue;
    }
    const head = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (head) {
      const tag = (head[1]?.length ?? 1) <= 2 ? 'h2' : 'h3';
      out.push(`<${tag}>${inline(head[2] ?? '', ctx)}</${tag}>`);
      i++;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? '')) {
        items.push(inline((lines[i] ?? '').replace(/^\s*[-*+]\s+/, ''), ctx));
        i++;
      }
      out.push(`<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i] ?? '')) {
        items.push(inline((lines[i] ?? '').replace(/^\s*\d+[.)]\s+/, ''), ctx));
        i++;
      }
      out.push(`<ol>${items.map((item) => `<li>${item}</li>`).join('')}</ol>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && !isBlockStart(lines[i] ?? '')) {
      para.push((lines[i] ?? '').trim());
      i++;
    }
    if (para.length) out.push(`<p>${inline(para.join(' '), ctx)}</p>`);
    else i++;
  }
  return out.join('\n');
}

function pageTable(pages: WikiPage[]): string {
  if (pages.length === 0) return '<p>The snapshot lists no pages here.</p>';
  const rows = pages
    .map(
      (page) =>
        `<tr><td><a href="${html(pageHref(page.path))}">${html(page.name)}</a></td><td>${html(page.description)}</td><td>${html(page.updated)}</td></tr>`,
    )
    .join('');
  return `<table><thead><tr><th>Page</th><th>Description</th><th>Updated</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function agentList(agents: string[]): string {
  if (agents.length === 0) return '<p>No agent folder is in the snapshot.</p>';
  return `<ul>${agents
    .map((agent) => `<li><a href="?agent=${html(encodeURIComponent(agent))}">${html(agent)}</a></li>`)
    .join('')}</ul>`;
}

const notKnown = (reason: string): string => top('The wiki is not known.', 'unknown', [], { problems: [reason] });

const agentOf = (page: WikiPage): string | undefined => /^experts\/([^/]+)\//.exec(page.path)?.[1];

export function page(found: Read, now: Date, view: View = {}): string {
  const { snapshot } = found;
  if (snapshot === undefined) return notKnown(found.problem ?? 'The wiki snapshot could not be read.');
  const problem =
    schemaProblem(snapshot) ??
    missing(
      snapshot,
      { commit: 'string', committed_at: 'string', generated_at: 'string', pages: 'list' },
      'wiki snapshot',
    );
  if (problem) return notKnown(problem);
  const generated = time(snapshot.generated_at);
  if (!generated || !time(snapshot.committed_at)) return notKnown('The wiki snapshot has an invalid timestamp.');
  const byPath = new Map<string, WikiPage>();
  for (const row of list(snapshot.pages)) {
    const lacks = missing(
      row,
      { path: 'string', name: 'string', description: 'string', updated: 'string' },
      'wiki page',
    );
    if (lacks) return notKnown(lacks);
    if (typeof row.body !== 'string') return notKnown('The wiki page lacks a body.');
    const path = text(row.path);
    if (
      !path.isWellFormed() ||
      !path.endsWith('.md') ||
      path.split('/').some((part) => !part || part === '.' || part === '..')
    )
      return notKnown('The wiki snapshot has an invalid page path.');
    if (byPath.has(path)) return notKnown('The wiki snapshot has a duplicate page path.');
    byPath.set(path, {
      path,
      name: text(row.name),
      description: text(row.description),
      updated: text(row.updated),
      body: row.body,
    });
  }
  if (!byPath.size) return notKnown('The wiki snapshot has no pages.');
  const old = stale({ generated_at: snapshot.generated_at }, now, MAX_MS, 'wiki snapshot');
  const commit = text(snapshot.commit).slice(0, 7);
  const said = `Snapshot of ${commit} made ${clock(generated)}, ${ago(text(snapshot.generated_at), now)}`;
  const header = top(said, old ? 'unknown' : 'plain', [], { problems: [old] });

  if (view.page !== undefined) {
    const one = byPath.get(view.page);
    if (one === undefined) return `${header}<p>The page is not in the snapshot.</p>`;
    return [
      header,
      `<h2>${html(one.name)}</h2>`,
      `<p class="note">${html(one.description)}</p>`,
      `<p class="as-of">Updated ${html(one.updated)}</p>`,
      markdown(one.body, one.path, byPath),
    ].join('');
  }

  const pages = [...byPath.values()];
  if (view.agent !== undefined) {
    const name = view.agent;
    const mine = pages.filter((one) => agentOf(one) === name);
    if (mine.length === 0) return `${header}<p>The agent is not in the snapshot.</p>`;
    const main = mine.find((one) => one.path === `experts/${name}/index.md`) ?? mine[0];
    return [
      header,
      `<h2>${html(name)}</h2>`,
      main ? markdown(main.body, main.path, byPath) : '',
      '<h2>Pages</h2>',
      pageTable(mine),
    ].join('');
  }

  const index = byPath.get('index.md');
  const shared = pages.filter((one) => !one.path.startsWith('experts/'));
  const agents = [...new Set(pages.map(agentOf).filter((one): one is string => one !== undefined))].sort();
  return [
    header,
    index ? markdown(index.body, index.path, byPath) : '<p>The snapshot has no index.md.</p>',
    '<h2>Shared pages</h2>',
    pageTable(shared),
    '<h2>Agents</h2>',
    agentList(agents),
  ].join('');
}
