/** Markdown as HTML: headings, paragraphs, lists, code blocks and links. Everything else stays as it was written. */
import { away, html } from './page.ts';

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6}) (.*)$/;
const ITEM = /^( {0,3})(?:([-*+])|(\d{1,9})[.)])( {1,4})(?=\S)/;
const LINK = /\[([^[\]]+)\]\((https:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g;

/** Links open in a new tab; a target that is not https stays as text. */
function inline(text: string): string {
  let out = '';
  let end = 0;
  for (const found of text.matchAll(LINK)) {
    out += html(text.slice(end, found.index)) + away(found[2] ?? '', found[1] ?? '');
    end = found.index + found[0].length;
  }
  return out + html(text.slice(end));
}

const indent = (line: string): number => line.length - line.trimStart().length;

/** The lines of one list item without its marker, from `at`, and where they end. */
function item(lines: string[], at: number, width: number): { inside: string[]; next: number } {
  const inside = [(lines[at] ?? '').slice(width)];
  let next = at + 1;
  for (; next < lines.length; next++) {
    const line = lines[next] ?? '';
    const blank = line.trim() === '';
    const after = blank ? lines.slice(next).find((one) => one.trim() !== '') : line;
    const belongs = after !== undefined && indent(after) >= width;
    const goesOn = !blank && inside.at(-1)?.trim() !== '' && !starts(line);
    if (!belongs && !goesOn) break;
    inside.push(line.slice(Math.min(width, indent(line))));
  }
  return { inside, next };
}

const starts = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || ITEM.test(line);

function blocks(lines: string[]): string {
  const out: string[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? '';
    const fence = FENCE.exec(line)?.[1];
    const heading = HEADING.exec(line);
    const first = ITEM.exec(line);
    if (line.trim() === '') {
      at++;
    } else if (fence !== undefined) {
      const close = lines.findIndex(
        (one, index) => index > at && one.trim().startsWith(fence) && !one.trim().replaceAll(fence[0] ?? '', ''),
      );
      const end = close < 0 ? lines.length : close;
      out.push(pre(lines.slice(at + 1, end)));
      at = end + 1;
    } else if (heading) {
      // The page's own headings are h2.
      const level = Math.min(6, (heading[1] ?? '').length + 2);
      out.push(`<h${level}>${inline((heading[2] ?? '').trim().replace(/ #+$/, ''))}</h${level}>`);
      at++;
    } else if (first) {
      const tag = first[2] === undefined ? 'ol' : 'ul';
      const items: string[] = [];
      for (;;) {
        const found = ITEM.exec(lines[at] ?? '');
        if (!found || (found[2] ?? '') !== (first[2] ?? '')) break;
        const { inside, next } = item(lines, at, found[0].length);
        items.push(`<li>${blocks(inside).replace(/^<p>(.*?)<\/p>/s, '$1')}</li>`);
        at = next;
        while (at < lines.length && lines[at]?.trim() === '') at++;
      }
      const start = Number(first[3] ?? 1);
      out.push(`<${tag}${start === 1 ? '' : ` start="${start}"`}>${items.join('')}</${tag}>`);
    } else if (indent(line) >= 4) {
      const from = at;
      while (at < lines.length && (lines[at]?.trim() === '' || indent(lines[at] ?? '') >= 4)) at++;
      out.push(pre(lines.slice(from, at).map((one) => one.slice(4))));
    } else {
      const from = at;
      while (at < lines.length && lines[at]?.trim() !== '' && (at === from || !starts(lines[at] ?? ''))) at++;
      out.push(`<p>${inline(lines.slice(from, at).join('\n'))}</p>`);
    }
  }
  return out.join('');
}

// HTML drops the first newline after <pre>.
const pre = (lines: string[]): string => `<pre>\n${html(lines.join('\n').trimEnd())}</pre>`;

export const markdown = (text: string): string =>
  blocks(text.split(/\r\n|\r|\n/).map((line) => line.replace(/^[ \t]+/, (space) => space.replaceAll('\t', '    '))));
