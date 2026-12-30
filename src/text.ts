/**
 * A page as plain text, for a reader who cannot open the console: its verdict and tiles with their colour in words,
 * headings, tables as Markdown rows, and notes. Charts are left out. It reads only the HTML this shell writes, so a
 * small tag walk is enough; record text is decoded back from the entities `html()` wrote.
 */

const COLOUR: Record<string, string> = {
  '#fdd8d8': 'RED',
  '#fde9c8': 'AMBER, not known',
  '#d7f5dd': 'GREEN',
  '#f3f4f6': 'GREY',
};
const decode = (value: string): string =>
  // html() writes every escape as a numeric entity, so decoding those once gives back the record's own text.
  value.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
const clean = (value: string): string =>
  decode(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
const colour = (attributes: string): string | undefined =>
  COLOUR[/background:(#[0-9a-f]{6})/.exec(attributes)?.[1] ?? ''];
const marked = (words: string, attributes: string): string => {
  const named = colour(attributes);
  return named ? `${words} [${named}]` : words;
};

export function text(page: string): string {
  const out: string[] = [];
  const body = page.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, '');
  const block =
    /<(p|h2|h3|li|summary|pre)\b([^>]*)>([\s\S]*?)<\/\1>|<div class="tile"([^>]*)>([\s\S]*?)<\/div>|<table>([\s\S]*?)<\/table>/g;
  let endsWithPre = false;
  for (const found of body.matchAll(block)) {
    const [, tag, attributes = '', inner = '', tileAttributes, tile, rows] = found;
    endsWithPre = tag === 'pre';
    if (endsWithPre) {
      // Like the browser, drop the one newline supplied by the markup, not whitespace from the record.
      out.push(decode(inner.replace(/^\n/, '')));
    } else if (tile !== undefined) {
      const part = (name: string): string => clean(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(tile)?.[1] ?? '');
      const note = part('small');
      out.push(
        `- ${part('span')}: ${part('b')}${note ? ` (${note})` : ''} [${colour(tileAttributes ?? '') ?? 'GREY'}]`,
      );
    } else if (rows !== undefined) {
      const lines = [...rows.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
        [...(row[1] ?? '').matchAll(/<t[hd]\b([^>]*)>([\s\S]*?)<\/t[hd]>/g)].map((one) =>
          marked(clean(one[2] ?? '').replace(/\|/g, '/'), one[1] ?? ''),
        ),
      );
      lines.forEach((cells, index) => {
        out.push(`| ${cells.join(' | ')} |`);
        if (index === 0) out.push(`|${' --- |'.repeat(cells.length)}`);
      });
    } else if (tag === 'h2' || tag === 'h3') {
      if (out.length) out.push('');
      out.push(`${tag === 'h2' ? '##' : '###'} ${clean(inner)}`);
    } else {
      const words = clean(inner);
      const named = colour(attributes);
      if (words) out.push(`${tag === 'li' ? '- ' : ''}${named ? `[${named}] ` : ''}${words}`);
    }
  }
  const lines = out.join('\n');
  return endsWithPre ? lines : `${lines.trimEnd()}\n`;
}
