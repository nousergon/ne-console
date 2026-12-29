/**
 * The agents' wiki: one hourly snapshot from Gen's wiki unit, read-only. The shared wiki is every page outside
 * `experts/`, each agent's wiki is its folder under `experts/<agent>/`, and one page can be opened by its path. A
 * missing or unreadable snapshot says the wiki is not known, never that it is empty.
 */
import { ago, top } from './blocks.ts';
import { away, html, isHttps } from './page.ts';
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

/** Refuse a snapshot whose schema this console does not read, without echoing an arbitrary rejected value. */
function schemaProblem(found: Json): string | undefined {
  if (!Object.hasOwn(found, 'schema')) return 'The wiki snapshot does not say its schema; this console reads schema 1.';
  const schema = found.schema;
  if (schema === 1) return undefined;
  if (typeof schema === 'number' && Number.isSafeInteger(schema))
    return 'The wiki snapshot has an unsupported schema. This console reads schema 1.';
  return 'The wiki snapshot has an invalid schema. This console reads schema 1.';
}

export async function read(s3: S3 | undefined): Promise<Read> {
  const parsed = await json(s3, SNAPSHOT);
  if (Object.keys(parsed).length === 0) return { problem: 'The wiki snapshot could not be read.' };
  const schema = schemaProblem(parsed);
  if (schema !== undefined) return { problem: schema };
  return { snapshot: parsed };
}

const pageHref = (path: string): string => `?page=${encodeURIComponent(path).replace(/%2F/g, '/')}`;
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
/** A scheme other than the one outside-link form, or a protocol-relative URL, is never made clickable. */
const blockedScheme = (target: string): boolean => target.startsWith('//') || SCHEME.test(target);

/** The folder name of an agent page, from the one rule that discovers and selects them. */
const agentOf = (path: string): string | undefined => /^experts\/([^/]+)\//.exec(path)?.[1];

/** Resolve a markdown link relative to the page it is on; only a `.md` path in the snapshot is a page link. */
function resolveLink(from: string, target: string, paths: Map<string, WikiPage>): string | undefined {
  const raw = target.split(/[?#]/, 1)[0] ?? '';
  let bare: string;
  try {
    bare = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (!bare.endsWith('.md') || blockedScheme(bare)) return undefined;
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

const wordChar = /[\p{L}\p{N}_]/u;
const spaceChar = /\s/u;
const charAt = (source: string, index: number): string => source[index] ?? '';
const isWord = (value: string): boolean => value !== '' && wordChar.test(value);
const isSpace = (value: string): boolean => value === '' || spaceChar.test(value);
const isPunct = (value: string): boolean => value !== '' && (/[!-/:-@[-`{-~]/.test(value) || /\p{P}/u.test(value));

/** The index just past a backtick code span starting at `at`, or undefined when it has no close of its own run length. */
function codeSpanEnd(source: string, at: number): number | undefined {
  let run = 1;
  while (source[at + run] === '`') run++;
  const marker = '`'.repeat(run);
  let from = at + run;
  while (from <= source.length - run) {
    const close = source.indexOf(marker, from);
    if (close === -1) return undefined;
    let after = close + run;
    while (source[after] === '`') after++;
    if (source[close - 1] !== '`' && after === close + run) return after;
    from = after;
  }
  return undefined;
}

type FoundLink = { label: string; target: string; end: number };

/** A markdown link at `at`, with balanced brackets in its label and parentheses in its destination. */
function parseLinkAt(source: string, at: number): FoundLink | undefined {
  if (source[at] !== '[') return undefined;
  let depth = 1;
  let j = at + 1;
  while (j < source.length && depth > 0) {
    const c = source[j] ?? '';
    if (c === '\\' && j + 1 < source.length) {
      j += 2;
      continue;
    }
    if (c === '`') {
      const end = codeSpanEnd(source, j);
      if (end !== undefined) {
        j = end;
        continue;
      }
    }
    if (c === '[') depth++;
    else if (c === ']') depth--;
    if (depth === 0) break;
    j++;
  }
  if (depth !== 0) return undefined;
  const label = source.slice(at + 1, j);
  if (source[j + 1] !== '(') return undefined;
  let k = j + 2;
  while (k < source.length && /\s/.test(source[k] ?? '')) k++;
  let target: string;
  if (source[k] === '<') {
    const start = ++k;
    while (k < source.length && source[k] !== '>') {
      if (source[k] === '\\' && k + 1 < source.length) k += 2;
      else k++;
    }
    if (source[k] !== '>') return undefined;
    target = source.slice(start, k);
    k++;
  } else {
    const start = k;
    let parens = 0;
    while (k < source.length) {
      const c = source[k] ?? '';
      if (c === '\\' && k + 1 < source.length) {
        k += 2;
        continue;
      }
      if (c === '(') parens++;
      else if (c === ')') {
        if (parens === 0) break;
        parens--;
      } else if (/\s/.test(c) && parens === 0) break;
      k++;
    }
    target = source.slice(start, k);
  }
  const beforeTitle = k;
  while (k < source.length && /\s/.test(source[k] ?? '')) k++;
  if (source[k] === ')') return { label, target, end: k + 1 };
  if (k === beforeTitle) return undefined;
  const quote = source[k];
  if (quote === '"' || quote === "'") {
    k++;
    while (k < source.length && source[k] !== quote) {
      if (source[k] === '\\' && k + 1 < source.length) k += 2;
      else k++;
    }
    if (source[k] !== quote) return undefined;
    k++;
  } else if (quote === '(') {
    k++;
    let parens = 1;
    while (k < source.length && parens > 0) {
      const c = source[k] ?? '';
      if (c === '\\' && k + 1 < source.length) {
        k += 2;
        continue;
      }
      if (c === '(') parens++;
      else if (c === ')') parens--;
      if (parens === 0) break;
      k++;
    }
    if (parens !== 0) return undefined;
    k++;
  } else {
    return undefined;
  }
  while (k < source.length && /\s/.test(source[k] ?? '')) k++;
  if (source[k] !== ')') return undefined;
  return { label, target, end: k + 1 };
}

/** Whether an emphasis run at `at` may open: it stays outside words, globs and code-like tokens. */
function canOpen(source: string, at: number, marker: string, length: number): boolean {
  const before = charAt(source, at - 1);
  const after = charAt(source, at + length);
  if (marker === '*' && (before === '/' || after === '/' || after === '.' || after === '_')) return false;
  if (after === '' || isSpace(after) || isWord(before)) return false;
  if (marker === '_') {
    const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
    const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
    return left && (!right || isPunct(before));
  }
  return !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
}

/** Whether an emphasis run at `at` may close: it does not split a word, a glob or a Python-style dunder name. */
function canClose(source: string, at: number, marker: string, length: number): boolean {
  const before = charAt(source, at - 1);
  const after = charAt(source, at + length);
  if (marker === '*' && (before === '/' || after === '/')) return false;
  if (before === '' || isSpace(before) || isWord(after)) return false;
  if (marker === '_') {
    if (after === '.' && isWord(charAt(source, at + length + 1))) return false;
    const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
    const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
    return right && (!left || isPunct(after));
  }
  return !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
}

/** The matching closing run, skipping escapes, code spans and links so a marker inside them cannot close it. */
function findClosing(source: string, from: number, marker: string, length: number): number | undefined {
  let i = from;
  while (i < source.length) {
    const c = source[i] ?? '';
    if (c === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (c === '`') {
      const end = codeSpanEnd(source, i);
      if (end !== undefined) {
        i = end;
        continue;
      }
    }
    if (c === '[') {
      const link = parseLinkAt(source, i);
      if (link !== undefined) {
        i = link.end;
        continue;
      }
    }
    if (c === marker) {
      let run = 1;
      while (source[i + run] === marker) run++;
      if (run === length) {
        const opens = canOpen(source, i, marker, length);
        const closes = canClose(source, i, marker, length);
        if (closes && !opens) return i;
        if (opens) {
          const nested = findClosing(source, i + run, marker, length);
          if (nested !== undefined) {
            i = nested + length;
            continue;
          }
        }
        if (closes) return i;
      }
      i += run;
      continue;
    }
    i++;
  }
  return undefined;
}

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
    const inner = inline(label, ctx);
    if (isHttps(target)) return away(target, label, inner);
    if (blockedScheme(target)) return inner;
    const resolved = resolveLink(ctx.page, target, ctx.paths);
    return resolved === undefined ? inner : `<a href="${html(pageHref(resolved))}">${inner}</a>`;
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
      const end = codeSpanEnd(source, i);
      if (end !== undefined) {
        flush();
        out += `<code>${html(source.slice(i + run, end - run))}</code>`;
        i = end;
        continue;
      }
      plain += '`'.repeat(run);
      i += run;
      continue;
    }
    if (ch === '[') {
      const linkAt = parseLinkAt(source, i);
      if (linkAt !== undefined) {
        flush();
        out += link(linkAt.label, linkAt.target);
        i = linkAt.end;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      let run = 1;
      while (source[i + run] === ch) run++;
      if (canOpen(source, i, ch, run)) {
        const end = findClosing(source, i + run, ch, run);
        if (end !== undefined) {
          const inner = source.slice(i + run, end);
          if (inner !== '') {
            flush();
            const rendered = inline(inner, ctx);
            out +=
              run === 1
                ? `<em>${rendered}</em>`
                : run === 2
                  ? `<strong>${rendered}</strong>`
                  : `<strong><em>${rendered}</em></strong>`;
            i = end + run;
            continue;
          }
        }
      }
      plain += ch;
      i++;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

type ListMarker = { ordered: boolean; number: number; indent: number; contentIndent: number; content: string };

function listMarker(line: string): ListMarker | undefined {
  const found = /^([ \t]*)([-*+]|\d+[.)])([ \t]+)(.*)$/.exec(line);
  if (!found) return undefined;
  const indent = (found[1] ?? '').length;
  const token = found[2] ?? '';
  const gap = found[3] ?? '';
  const ordered = /^\d/.test(token);
  return {
    ordered,
    number: ordered ? Number.parseInt(token, 10) : 1,
    indent,
    contentIndent: indent + token.length + gap.length,
    content: found[4] ?? '',
  };
}

const leadingIndent = (line: string): number => /^[ \t]*/.exec(line)?.[0].length ?? 0;
const blankLine = (line: string): boolean => /^\s*$/.test(line);
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const fenceStart = (line: string): boolean => FENCE.test(line);
const headingStart = (line: string): boolean => HEADING.test(line);

function dedent(line: string, count: number): string {
  let at = 0;
  while (at < line.length && at < count && (line[at] === ' ' || line[at] === '\t')) at++;
  return line.slice(at);
}

/** A small markdown renderer: headings, paragraphs, lists, code, fenced blocks, bold, italics and links. */
function markdown(source: string, page: string, paths: Map<string, WikiPage>): string {
  const ctx: Ctx = { page, paths };
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  return renderBlocks(lines, ctx).join('\n');
}

function renderBlocks(lines: string[], ctx: Ctx): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (blankLine(line)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence?.[1]) {
      const marker = fence[1][0] ?? '`';
      const count = fence[1].length;
      const close = new RegExp(`^[ \\t]*${marker}{${count},}[ \\t]*$`);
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
    const head = HEADING.exec(line);
    if (head) {
      const tag = (head[1]?.length ?? 1) <= 2 ? 'h2' : 'h3';
      out.push(`<${tag}>${inline(head[2] ?? '', ctx)}</${tag}>`);
      i++;
      continue;
    }
    const marker = listMarker(line);
    if (marker !== undefined) {
      const list = renderList(lines, i, marker.indent, marker.ordered, ctx);
      out.push(list.html);
      i = list.next;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const one = lines[i] ?? '';
      if (blankLine(one) || fenceStart(one) || headingStart(one) || listMarker(one) !== undefined) break;
      para.push(one.trim());
      i++;
    }
    if (para.length) out.push(`<p>${inline(para.join(' '), ctx)}</p>`);
    else i++;
  }
  return out;
}

function renderList(
  lines: string[],
  start: number,
  baseIndent: number,
  ordered: boolean,
  ctx: Ctx,
): { html: string; next: number } {
  const items: string[] = [];
  let startNumber = 1;
  let first = true;
  let i = start;
  while (i < lines.length) {
    const marker = listMarker(lines[i] ?? '');
    if (marker === undefined || marker.indent !== baseIndent || marker.ordered !== ordered) break;
    if (first) {
      startNumber = marker.number;
      first = false;
    }
    const itemLines = [marker.content];
    i++;
    while (i < lines.length) {
      const line = lines[i] ?? '';
      if (blankLine(line)) {
        let k = i;
        while (k < lines.length && blankLine(lines[k] ?? '')) k++;
        if (k >= lines.length) {
          i = k;
          break;
        }
        const next = lines[k] ?? '';
        const nextMarker = listMarker(next);
        const nextIndent = leadingIndent(next);
        if (nextMarker !== undefined && nextMarker.indent === baseIndent) {
          i = k;
          break;
        }
        if (nextIndent > baseIndent) {
          for (let blank = i; blank < k; blank++) itemLines.push('');
          i = k;
          continue;
        }
        i = k;
        break;
      }
      const nextMarker = listMarker(line);
      const indent = leadingIndent(line);
      if (nextMarker !== undefined && nextMarker.indent === baseIndent) break;
      if (nextMarker !== undefined && nextMarker.indent < baseIndent) break;
      if (nextMarker !== undefined && nextMarker.indent > baseIndent) {
        itemLines.push(line);
        i++;
        continue;
      }
      if (indent > baseIndent) {
        itemLines.push(line);
        i++;
        continue;
      }
      if (headingStart(line) || fenceStart(line)) break;
      itemLines.push(line);
      i++;
    }
    const blocks = renderBlocks(
      itemLines.map((one, index) => (index === 0 ? one : dedent(one, marker.contentIndent))),
      ctx,
    );
    if (blocks[0]?.startsWith('<p>') && blocks[0].endsWith('</p>')) blocks[0] = blocks[0].slice(3, -4);
    items.push(`<li>${blocks.join('')}</li>`);
    const next = listMarker(lines[i] ?? '');
    if (next === undefined || next.indent !== baseIndent || next.ordered !== ordered) break;
  }
  const tag = ordered ? 'ol' : 'ul';
  const attr = ordered && startNumber !== 1 ? ` start="${startNumber}"` : '';
  return { html: `<${tag}${attr}>${items.join('')}</${tag}>`, next: i };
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
      path.includes('\\') ||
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
  const pages = [...byPath.values()];
  const index = byPath.get('index.md');
  const sharedView = view.page === undefined && view.agent === undefined;
  const lacksIndex = sharedView && index === undefined ? 'The wiki snapshot lacks index.md.' : undefined;
  const old = stale({ generated_at: snapshot.generated_at }, now, MAX_MS, 'wiki snapshot');
  const future = generated.getTime() > now.getTime() ? 'The wiki snapshot is dated in the future.' : undefined;
  const commit = text(snapshot.commit).slice(0, 7);
  const said = `Snapshot of ${commit} made ${clock(generated)}, ${ago(text(snapshot.generated_at), now)}`;
  const header = top(said, old || future || lacksIndex ? 'unknown' : 'plain', [], {
    problems: [old, future, lacksIndex],
  });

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

  if (view.agent !== undefined) {
    const name = view.agent;
    const mine = pages.filter((one) => agentOf(one.path) === name);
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

  const shared = pages.filter((one) => !one.path.startsWith('experts/'));
  const agents = [
    ...new Set(pages.map((one) => agentOf(one.path)).filter((one): one is string => one !== undefined)),
  ].sort();
  return [
    header,
    index ? markdown(index.body, index.path, byPath) : '',
    '<h2>Shared pages</h2>',
    pageTable(shared),
    '<h2>Agents</h2>',
    agentList(agents),
  ].join('');
}
