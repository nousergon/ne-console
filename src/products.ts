/**
 * One row per product: how many of its in-service components are ok, need attention or can't be told, from the
 * console-metrics check's `rows.json`, where the hourly copy writes each component's judged state. The judgement
 * has one home, that copy; this only counts it. Nothing here touches the database.
 */
import { type Cell, cell } from './blocks.ts';
import { MENU } from './menu.ts';
import { html } from './page.ts';
import { clock, head, type Json, problem, type Record_, text } from './record.ts';

const WHAT = 'table of components';
/** Shown by name beside the counts: what needs someone, then what can't be told. */
const NAMED = 4;

/** `checks`: the checks that judged the components needing someone; several components can share one. */
type Count = { product: string; ok: number; bad: string[]; unknown: string[]; checks: string[] };

/** "5 h" or "40 min": how long ago, or how soon, in the unit a reader takes in at a glance. */
const span = (ms: number): string =>
  ms >= 5_400_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.max(0, Math.round(ms / 60_000))} min`;

/**
 * When a component needing someone was judged and when it is judged next, from its row's `ran_at` and
 * `cadence_minutes`. A daily check's red can be hours old, and its subject may have recovered since, so the age is shown.
 */
function judged(row: Json, now: Date): string {
  const ran = Date.parse(text(row.ran_at));
  if (Number.isNaN(ran)) return '';
  const cadence = Number(row.cadence_minutes);
  const next = Number.isFinite(cadence) && cadence > 0 ? ran + cadence * 60_000 - now.getTime() : undefined;
  return `, judged ${span(now.getTime() - ran)} ago${next === undefined ? '' : next > 0 ? `, next in ${span(next)}` : ''}`;
}

/** The rows counted per product, products with something wrong first. */
export function count(found: Record_, now?: Date): Count[] {
  const by = new Map<string, Count>();
  for (const row of found.rows) {
    if (text(row.lifecycle) !== 'in-service') continue;
    const product = text(row.product) || 'Unnamed';
    const mine = by.get(product) ?? { product, ok: 0, bad: [], unknown: [], checks: [] };
    by.set(product, mine);
    const state = text(row.state);
    const name = text(row.component_id);
    if (state === 'ok') mine.ok += 1;
    else if (state === 'attention' || state === 'error') {
      mine.bad.push(`${name} (${state}${now ? judged(row, now) : ''})`);
      mine.checks.push(text(row.check_id) || name);
    } else mine.unknown.push(`${name} (${state || 'unknown'})`);
  }
  return [...by.values()].sort(
    (a, b) => b.bad.length - a.bad.length || b.unknown.length - a.unknown.length || a.product.localeCompare(b.product),
  );
}

/**
 * The table as HTML. A product with nothing ok and nothing wrong reads as not known, never as fine. A table that is
 * unread, old or failed shows only why: its last counts are not shown as current.
 */
export function products(found: Record_, now: Date): string {
  if (problem(found, now, WHAT)) return head(found, now, WHAT);
  // One row per page, in menu order; components whose product is no page's are gathered in one last row by product.
  const counted = count(found, now);
  const pages = MENU.items.filter((item) => item.slug !== 'home');
  const stray = counted.filter((line) => !pages.some((item) => item.title === line.product));
  // Until the product map names pages, no page has a row of its own: then only the gathered row is shown.
  const anyMapped = pages.some((item) => counted.some((line) => line.product === item.title));
  const lines: { name: string; line: Count | undefined }[] = [
    ...(anyMapped ? pages : []).map((item) => ({
      name: `<a href="${html(item.slug)}">${html(item.title)}</a>`,
      line: counted.find((line) => line.product === item.title),
    })),
    ...(stray.length
      ? [
          {
            name: 'Not on a page yet',
            line: {
              product: '',
              ok: stray.reduce((sum, line) => sum + line.ok, 0),
              bad: stray.flatMap((line) => line.bad.map((one) => `${line.product}: ${one}`)),
              unknown: stray.flatMap((line) => line.unknown.map((one) => `${line.product}: ${one}`)),
              checks: stray.flatMap((line) => line.checks),
            },
          },
        ]
      : []),
  ];
  const rows = lines
    .map(({ name, line }) => {
      if (line === undefined)
        return `<tr><td style="background:#f3f4f6">${name}</td><td colspan="4">No component is mapped to this page yet.</td></tr>`;
      // Every component that needs someone is named; only those that can't be told are cut short.
      const shown = line.unknown.slice(0, NAMED);
      const named = [...line.bad, ...shown];
      const rest =
        line.unknown.length > shown.length ? ` and ${line.unknown.length - shown.length} more not known` : '';
      const colour = line.bad.length ? '#fdd8d8' : line.unknown.length ? '#fde9c8' : '#d7f5dd';
      return `<tr><td style="background:${colour}">${name}</td><td>${line.ok}</td><td>${line.bad.length}</td><td>${line.unknown.length}</td><td>${html(named.join(', ') + rest)}</td></tr>`;
    })
    .join('');
  return `${head(found, now, WHAT)}<table><thead><tr><th>Page</th><th>OK</th><th>Needs someone</th><th>Not known</th><th>Which</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** A long result's first failing line, after any "N of M ok." count, with the whole result one click away. */
export function firstLine(summary: string): Cell {
  const body = summary.replace(/^\d+ of \d+ ok\.\s*/, '');
  const first = body.split(/;\s+/)[0] ?? '';
  const short = first.length > 160 ? `${first.slice(0, 157)}...` : first;
  return short === summary ? summary : { text: short || summary.slice(0, 157), more: summary };
}

/**
 * One page's components: those needing someone and those that can't be told, by name with their last result; the
 * healthy ones as a count. `names` are the product names the page covers.
 */
export function components(found: Record_, names: string[], now: Date): string {
  if (problem(found, now, WHAT)) return head(found, now, WHAT);
  const mine = found.rows.filter((row) => text(row.lifecycle) === 'in-service' && names.includes(text(row.product)));
  const ok = mine.filter((row) => text(row.state) === 'ok').length;
  const rank = (state: string): number => (state === 'error' ? 0 : state === 'attention' ? 1 : 2);
  const rest = mine
    .filter((row) => text(row.state) !== 'ok')
    .sort(
      (a, b) => rank(text(a.state)) - rank(text(b.state)) || text(a.component_id).localeCompare(text(b.component_id)),
    );
  // Components judged by one shared check carry its one result: they share a row, so its sentence is not repeated as
  // if each part had everything wrong with the whole.
  const groups = new Map<string, Json[]>();
  for (const row of rest) {
    const key = `${text(row.check_id) || text(row.component_id)}\u0000${text(row.state)}\u0000${text(row.summary)}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const rows = [...groups.values()]
    .map((group) => {
      const row = group[0] as Json;
      const state = text(row.state) || 'unknown';
      const colour = state === 'error' || state === 'attention' ? '#fdd8d8' : '#fde9c8';
      const ran = text(row.ran_at) ? clock(new Date(text(row.ran_at))) : '';
      const names = group.map((one) => text(one.component_id)).join(', ');
      const shared = group.length > 1 ? ` (one check: ${text(row.check_id)})` : '';
      return `<tr><td style="background:${colour}">${html(names + shared)}</td><td>${html(state)}</td><td>${html(ran || 'never')}</td><td>${cell(firstLine(text(row.summary)))}</td></tr>`;
    })
    .join('');
  const table = rows
    ? `<table><thead><tr><th>Component</th><th>State</th><th>Last result</th><th>What it said</th></tr></thead><tbody>${rows}</tbody></table>`
    : '';
  // A page with no component mapped shows no block at all, rather than an empty one.
  if (mine.length === 0) return '';
  const said = `${ok} of ${mine.length} components are ok.`;
  return `${head(found, now, WHAT)}<p>${html(said)}</p>${table}`;
}
