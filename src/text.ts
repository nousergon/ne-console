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

function* blocks(page: string) {
  const body = page.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, '');
  const block =
    /<(p|h2|h3|li|summary|pre)\b([^>]*)>([\s\S]*?)<\/\1>|<div class="tile"([^>]*)>([\s\S]*?)(<\/div>|$)|<table>([\s\S]*?)<\/table>/g;
  for (const found of body.matchAll(block)) {
    const inner = found[5];
    if (inner === undefined) {
      yield { found, tile: undefined };
    } else {
      // The tile renderer in blocks.ts escapes each field before putting it in these tags.
      const [, value, label, note = ''] =
        /^<b>([^<]*)<\/b><span>([^<]*)<\/span>(?:<small>([^<]*)<\/small>)?$/.exec(inner) ?? [];
      if (!found[6] || value === undefined || label === undefined) throw new Error('Malformed tile');
      yield { found, tile: { value: clean(value), label: clean(label), note: clean(note) } };
    }
  }
}

export function tiles(page: string): { label: string; value: string }[] {
  const out = [];
  for (const { tile } of blocks(page)) {
    if (tile) out.push({ value: tile.value, label: tile.label });
  }
  return out;
}

export function text(page: string): string {
  const out: string[] = [];
  let endsWithPre = false;
  for (const { found, tile } of blocks(page)) {
    const [, tag, attributes = '', inner = '', tileAttributes, , , rows] = found;
    endsWithPre = tag === 'pre';
    if (endsWithPre) {
      // Like the browser, drop the one newline supplied by the markup, not whitespace from the record.
      out.push(decode(inner.replace(/^\n/, '')));
    } else if (tile) {
      const { value, label, note } = tile;
      out.push(`- ${label}: ${value}${note ? ` (${note})` : ''} [${colour(tileAttributes ?? '') ?? 'GREY'}]`);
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
