/**
 * The parts every page is built from, so pages look alike: the verdict line, a row of numbers, a table, and a
 * missing-data line. Every value goes through `html`.
 */
import { away, html } from './page.ts';
import { verdictOf } from './record.ts';

/** 'watch' is known and not as wanted: its own amber, so that no reader, people or `text.ts`, takes it for not known. */
export type Tone = 'good' | 'bad' | 'unknown' | 'watch' | 'plain';
/**
 * The page's tone from its signals: one bad signal makes it bad, whatever else is unknown; otherwise one unknown
 * makes it unknown, and otherwise one to watch makes it that; only all good is good. Every page judges this way, so
 * not knowing one thing never hides another that is known to be wrong.
 */
export const worst = (...tones: Tone[]): Tone =>
  tones.includes('bad')
    ? 'bad'
    : tones.some((one) => one !== 'good' && one !== 'plain' && one !== 'watch')
      ? 'unknown'
      : tones.includes('watch')
        ? 'watch'
        : tones.includes('good')
          ? 'good'
          : // A page that judges nothing, only shows figures, is neither good nor wrong.
            'plain';
export const TONE: Readonly<Record<Tone, string>> = {
  good: '#d7f5dd',
  bad: '#fdd8d8',
  unknown: '#fde9c8',
  watch: '#fdecb8',
  plain: '#f3f4f6',
};

/** The page's first line: what a reader who stops here must know. */
export const verdict = (text: string, tone: Tone): string =>
  `<p class="verdict" style="background:${TONE[tone]}">${html(text)}</p>`;

export type Tile = { label: string; value: string; note?: string; tone?: Tone };
/** A number that is not there, in whole or in part ("12 of –"), is never good, whatever its tile was told. */
const judged = (tile: Tile): Tile =>
  tile.tone !== 'bad' && (/(^|\s)[–-](?![\d.])/.test(tile.value) || /not known/i.test(tile.value))
    ? { ...tile, tone: 'unknown' }
    : tile;
/** A named signal the page judges but shows as no number, such as one of its checks. */
export type Signal = [name: string, tone: Tone];
/**
 * The page's verdict, its problems and its numbers, judged together. The verdict's colour is the worst of the page's
 * own, every number's, every named signal's, and unknown for any record problem; and the line names each number or
 * signal at that worst level unless the caller summarizes missing figures. Nothing wrong or not known can sit
 * under a green line, or under a red one that does not say why. This is the only way a page shows its numbers.
 */
export function top(
  said: string,
  tone: Tone,
  numbers: Tile[],
  more: { problems?: (string | undefined)[]; signals?: Signal[]; below?: Tile[]; summarizeUnknown?: boolean } = {},
): string {
  const all = numbers.map(judged);
  const below = (more.below ?? []).map(judged);
  const found = (more.problems ?? []).filter((line): line is string => line !== undefined);
  const items: Signal[] = [
    ...[...all, ...below].map((tile): Signal => [tile.label, tile.tone ?? 'plain']),
    ...(more.signals ?? []),
  ];
  const final = worst(tone, ...items.map(([, one]) => one), found.length ? 'unknown' : 'plain');
  const named = (want: Tone) => [
    ...new Set(items.filter(([, one]) => one === want).map(([name]) => name.toLowerCase())),
  ];
  const bad = named('bad');
  const unknown = named('unknown');
  const extra =
    final === 'bad' && bad.length
      ? ` Not ok: ${bad.join(', ')}.`
      : final === 'unknown' && unknown.length && !more.summarizeUnknown
        ? ` Not known: ${unknown.join(', ')}.`
        : final === 'unknown' && found.length && tone === 'good'
          ? ' Some figures are not current; see below.'
          : '';
  return `${verdict(`${said}${extra}`, final)}${problems(found)}${tiles(all)}${below.length ? tiles(below) : ''}`;
}
/** Three to five numbers, each with what it is compared to in its note; one that is not known never looks good. */
export const tiles = (found: Tile[]): string =>
  `<div class="tiles">${found
    .map(judged)
    .map(
      (tile) =>
        `<div class="tile" style="background:${TONE[tile.tone ?? 'plain']}"><b>${html(tile.value)}</b><span>${html(tile.label)}</span>${tile.note ? `<small>${html(tile.note)}</small>` : ''}</div>`,
    )
    .join('')}</div>`;

/** A cell: text, or text that links to an outside page. Only https links are kept, so a record can't plant a script. */
/** A cell is text, a link, or a short line whose long text opens on a click. */
export type Cell = string | { text: string; href: string } | { text: string; more: string };
export const cell = (value: Cell): string =>
  typeof value === 'string'
    ? html(value)
    : 'more' in value
      ? `<details><summary>${html(value.text)}</summary>${html(value.more)}</details>`
      : away(value.href, value.text);

/** A table; a row's tone colours its first cell. */
export function table(heads: string[], rows: { cells: Cell[]; tone?: Tone }[], empty: string): string {
  if (rows.length === 0) return `<p>${html(empty)}</p>`;
  const body = rows
    .map(
      (row) =>
        `<tr>${row.cells
          .map((value, index) =>
            index === 0 && row.tone
              ? `<td style="background:${TONE[row.tone]}">${cell(value)}</td>`
              : `<td>${cell(value)}</td>`,
          )
          .join('')}</tr>`,
    )
    .join('');
  return `<table><thead><tr>${heads.map((head) => `<th>${html(head)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`;
}

/** How long ago, in the unit a reader takes in at a glance. */
export const ago = (iso: string, now: Date): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '–';
  const minutes = Math.round((now.getTime() - at.getTime()) / 60_000);
  return minutes < 120
    ? `${minutes} min ago`
    : minutes < 2880
      ? `${Math.round(minutes / 60)} h ago`
      : `${Math.round(minutes / 1440)} d ago`;
};

const TONE_OF = { ok: 'good', bad: 'bad', unknown: 'unknown' } as const;
/** What happens next for a check in each state, and who does it. */
const NEXT_STEP = {
  ok: '–',
  bad: "The check's owner fixes what it found; it turns green at its next good run.",
  unknown: "Its record is missing or late: the check's owner finds out why it stopped writing.",
} as const;
/** A row per check verdict (`latest.json`): its state, when it ran and what it found. */
export const checks = (found: { id: string; found: Record<string, unknown> }[], now: Date): string => {
  const said = (value: unknown): string => (typeof value === 'string' ? value : '');
  return table(
    ['Check', 'State', 'Ran', 'What it found', 'Next step'],
    found.map((check) => ({
      cells: [
        said(check.found.label) || check.id,
        verdictOf(check.found, now) === 'unknown'
          ? said(check.found.status)
            ? 'out of date'
            : 'not read'
          : said(check.found.status),
        said(check.found.ran_at) ? ago(said(check.found.ran_at), now) : '–',
        said(check.found.summary),
        NEXT_STEP[verdictOf(check.found, now)],
      ],
      tone: TONE_OF[verdictOf(check.found, now)],
    })),
    'No check was read.',
  );
};

/** The lines that say which records are out of date or unread, shown under the verdict. */
export const problems = (lines: (string | undefined)[]): string =>
  lines
    .filter((line): line is string => line !== undefined)
    .map((line) => `<p class="problem">${html(line)}</p>`)
    .join('');

export const heading = (text: string): string => `<h2>${html(text)}</h2>`;

/** Numbers as people read them. */
export const pct = (value: number | null | undefined, signed = false): string =>
  typeof value === 'number' && Number.isFinite(value) ? `${signed && value > 0 ? '+' : ''}${value.toFixed(1)}%` : '–';
export const usd = (value: number | null | undefined): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '–';
  const whole = Math.round(value);
  return `${whole < 0 ? '-' : ''}$${Math.abs(whole).toLocaleString('en-US')}`;
};
export const day = (at: Date): string => at.toISOString().slice(0, 10);
/** The UTC date and time, to the minute. */
export const utcMinute = (at: number): string =>
  Number.isNaN(at) ? '–' : new Date(at).toISOString().slice(0, 16).replace('T', ' ');
/** A code name read aloud, with the code kept after it for search: "Sleeve top10 (r:sleeve_top10)". */
export const plain = (code: string): string => {
  const words = code
    .replace(/^[a-z]:/, '')
    .replace(/[_:-]+/g, ' ')
    .trim();
  return words && words !== code ? `${words[0]?.toUpperCase()}${words.slice(1)} (${code})` : code;
};

/** A usage day's Pacific date at its end: a day runs 7 PM to 7 PM PT and its row is named by its start, so a reader goes by its end. */
export const usageEnd = (row: { day_end?: unknown; day?: unknown }): string => {
  const at = Date.parse(String(row.day_end ?? ''));
  return Number.isNaN(at) ? String(row.day ?? '') : PT_DATE.format(new Date(at));
};
/** Past this, the newest full usage day is late: the next one is due 70 minutes after each day ends. */
const USAGE_LATE_MS = 26 * 3_600_000;
/** The newest full usage day, said by its end, with "late" when no newer day arrived on time. */
export const usageDay = (row: { day_end?: unknown; day?: unknown }, now: Date): { said: string; late: boolean } => {
  const at = Date.parse(String(row.day_end ?? ''));
  if (Number.isNaN(at)) return { said: `the day of ${String(row.day ?? '-')}, end not recorded`, late: true };
  const when = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    timeZoneName: 'short',
  }).format(new Date(at));
  const late = now.getTime() - at > USAGE_LATE_MS;
  return { said: `the day ending ${when}${late ? ' (late)' : ''}`, late };
};
const PT_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
