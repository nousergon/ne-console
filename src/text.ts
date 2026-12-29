/**
 * A page as plain text, for a reader who cannot open the console: its verdict and tiles with their colour in words,
 * headings, tables as Markdown rows, and notes. Charts are left out. It reads only the HTML this shell writes, so a
 * small tree walk is enough; record text is decoded back from the entities `html()` wrote.
 */

const COLOUR: Record<string, string> = {
  '#fdd8d8': 'RED',
  '#fde9c8': 'AMBER, not known',
  '#d7f5dd': 'GREEN',
  '#f3f4f6': 'GREY',
};
const decode = (value: string): string =>
  // html() writes every escape as a numeric entity, so decoding those once gives back the record's own text.
  value.replace(/&#(\d+);/g, (_, code: string) => {
    try {
      return String.fromCodePoint(Number(code));
    } catch {
      return '';
    }
  });
const colour = (attributes: string): string | undefined =>
  COLOUR[/background:(#[0-9a-f]{6})/.exec(attributes)?.[1] ?? ''];
const marked = (words: string, attributes: string): string => {
  const named = colour(attributes);
  return named ? `${words} [${named}]` : words;
};
const attr = (attributes: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
const hasClass = (attributes: string, name: string): boolean =>
  (attr(attributes, 'class') ?? '').split(/\s+/).includes(name);

type Node = string | { tag: string; attrs: string; children: Node[] };
type Element = Exclude<Node, string>;

const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'wbr']);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'nav',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'pre',
  'table',
  'figure',
  'blockquote',
  'details',
  'summary',
]);
const ITEM_BLOCK = new Set([
  'p',
  'div',
  'section',
  'ul',
  'ol',
  'pre',
  'table',
  'blockquote',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'details',
  'summary',
]);

/** Parse the shell's own well-formed HTML into a small tree, so nested lists and code blocks keep their shape. */
function parseHtml(source: string): Node[] {
  const root: Node[] = [];
  const stack: Element[] = [];
  let current = root;
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
  for (const found of source.matchAll(tag)) {
    const [, closing, name, attrs, words] = found;
    if (words !== undefined) {
      if (words) current.push(words);
      continue;
    }
    const tagName = (name ?? '').toLowerCase();
    if (closing) {
      for (let at = stack.length - 1; at >= 0; at--) {
        if (stack[at]?.tag === tagName) {
          stack.length = at;
          current = stack[stack.length - 1]?.children ?? root;
          break;
        }
      }
      continue;
    }
    const node: Element = { tag: tagName, attrs: attrs ?? '', children: [] };
    current.push(node);
    if (!VOID.has(tagName) && !/\/\s*$/.test(attrs ?? '')) {
      stack.push(node);
      current = node.children;
    }
  }
  return root;
}

/** Raw text of a node, preserving spaces and newlines, with entities decoded. */
function rawText(nodes: Node[]): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') out += decode(node);
    else if (node.tag === 'br') out += '\n';
    else if (node.tag !== 'script' && node.tag !== 'style' && node.tag !== 'svg') out += rawText(node.children);
  }
  return out;
}

/** Inline text, keeping inline code's own spaces and turning links into "label (href)". */
function inline(nodes: Node[]): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += decode(node).replace(/[ \t\r\n\f]+/g, ' ');
      continue;
    }
    if (node.tag === 'script' || node.tag === 'style' || node.tag === 'svg' || node.tag === 'figure') continue;
    if (node.tag === 'br') {
      out += ' ';
      continue;
    }
    if (node.tag === 'code') {
      out += rawText(node.children);
      continue;
    }
    if (node.tag === 'a') {
      const href = attr(node.attrs, 'href');
      const words = inline(node.children);
      out += href === undefined ? words : `${words} (${decode(href)})`;
      continue;
    }
    if (BLOCK.has(node.tag)) {
      const words = inline(node.children);
      out += words ? ` ${words} ` : ' ';
      continue;
    }
    out += inline(node.children);
  }
  return out;
}

const child = (nodes: Node[], tagName: string): Element | undefined =>
  nodes.find((node): node is Element => typeof node !== 'string' && node.tag === tagName);

function tile(nodes: Node[], attrs: string): string {
  const name = child(nodes, 'span');
  const value = child(nodes, 'b');
  const note = child(nodes, 'small');
  const span = name ? inline(name.children).trim() : '';
  const number = value ? inline(value.children).trim() : '';
  const detail = note ? inline(note.children).trim() : '';
  return `- ${span}: ${number}${detail ? ` (${detail})` : ''} [${colour(attrs) ?? 'GREY'}]`;
}

function table(nodes: Node[], lines: string[], indent: string): void {
  const rows: Element[] = [];
  const walk = (found: Node[]): void => {
    for (const node of found) {
      if (typeof node === 'string') continue;
      if (node.tag === 'tr') rows.push(node);
      else walk(node.children);
    }
  };
  walk(nodes);
  rows.forEach((row, index) => {
    const cells: string[] = [];
    for (const cell of row.children) {
      if (typeof cell === 'string' || (cell.tag !== 'td' && cell.tag !== 'th')) continue;
      cells.push(marked(inline(cell.children).trim().replace(/\|/g, '/'), cell.attrs));
    }
    lines.push(`${indent}| ${cells.join(' | ')} |`);
    if (index === 0) lines.push(`${indent}|${' --- |'.repeat(cells.length)}`);
  });
}

function list(node: Element, lines: string[], indent: string): void {
  const ordered = node.tag === 'ol';
  const start = attr(node.attrs, 'start');
  let number = start && /^\d+$/.test(start) ? Number(start) : 1;
  for (const item of node.children) {
    if (typeof item === 'string' || item.tag !== 'li') continue;
    const marker = ordered ? `${number}. ` : '- ';
    if (ordered) number++;
    const words: Node[] = [];
    const blocks: Element[] = [];
    for (const part of item.children) {
      if (typeof part !== 'string' && ITEM_BLOCK.has(part.tag)) blocks.push(part);
      else words.push(part);
    }
    const first = inline(words).trim();
    if (first) lines.push(`${indent}${marker}${first}`);
    else if (blocks.length === 0) lines.push(`${indent}${marker.trimEnd()}`);
    for (const block of blocks) {
      if (block.tag === 'ul' || block.tag === 'ol') {
        list(block, lines, `${indent}  `);
      } else if (block.tag === 'pre') {
        for (const one of rawText(block.children).split('\n')) lines.push(one);
      } else if (block.tag === 'p') {
        const words = inline(block.children).trim();
        if (words) lines.push(`${indent}  ${words}`);
      } else {
        const sub: string[] = [];
        blocksOf([block], sub, '');
        lines.push(...sub.map((one) => (one === '' ? '' : `${indent}  ${one}`)));
      }
    }
  }
}

function blocksOf(nodes: Node[], lines: string[], indent: string): void {
  let inlineRun: Node[] = [];
  const flush = (): void => {
    if (!inlineRun.length) return;
    const words = inline(inlineRun).trim();
    if (words) lines.push(`${indent}${words}`);
    inlineRun = [];
  };
  for (const node of nodes) {
    if (typeof node === 'string') {
      inlineRun.push(node);
      continue;
    }
    if (node.tag === 'script' || node.tag === 'style' || node.tag === 'svg' || node.tag === 'figure') {
      flush();
      continue;
    }
    if (node.tag === 'p') {
      flush();
      const words = inline(node.children).trim();
      const named = colour(node.attrs);
      if (words) lines.push(`${indent}${named ? `[${named}] ` : ''}${words}`);
      continue;
    }
    if (node.tag === 'h1' || node.tag === 'h2' || node.tag === 'h3' || node.tag === 'h4') {
      flush();
      const words = inline(node.children).trim();
      if (words) {
        const hashes = node.tag === 'h1' ? '#' : node.tag === 'h2' ? '##' : node.tag === 'h3' ? '###' : '####';
        lines.push('', `${indent}${hashes} ${words}`);
      }
      continue;
    }
    if (node.tag === 'pre') {
      flush();
      for (const one of rawText(node.children).split('\n')) lines.push(one);
      continue;
    }
    if (node.tag === 'ul' || node.tag === 'ol') {
      flush();
      list(node, lines, indent);
      continue;
    }
    if (node.tag === 'table') {
      flush();
      table(node.children, lines, indent);
      continue;
    }
    if (node.tag === 'div' && hasClass(node.attrs, 'tile')) {
      flush();
      lines.push(`${indent}${tile(node.children, node.attrs)}`);
      continue;
    }
    if (BLOCK.has(node.tag)) {
      flush();
      blocksOf(node.children, lines, indent);
      continue;
    }
    inlineRun.push(node);
  }
  flush();
}

export function text(page: string): string {
  const body = page.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, '');
  const lines: string[] = [];
  blocksOf(parseHtml(body), lines, '');
  return `${lines.join('\n').trim()}\n`;
}
