/**
 * One row per product: how many of its components are ok, need attention or can't be told, from the
 * console-metrics check's `rows.json`, where the hourly copy writes each component's judged state. The judgement
 * has one home, that copy; this only counts it. Nothing here touches the database.
 */
import { type Cell, cell } from './blocks.ts';
import { MENU } from './menu.ts';
import { html } from './page.ts';
import { clock, head, type Json, problem, type Record_, text } from './record.ts';

const WHAT = 'table of components';
const IN_SERVICE = 'in-service';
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
    const lifecycle = text(row.lifecycle);
    if (lifecycle && lifecycle !== IN_SERVICE) continue;
    const product = text(row.product) || 'Unnamed';
    const mine = by.get(product) ?? { product, ok: 0, bad: [], unknown: [], checks: [] };
    by.set(product, mine);
    const state = text(row.state);
    const name = text(row.component_id);
    if (!lifecycle) mine.unknown.push(`${name} (no lifecycle)`);
    if (state === 'attention' || state === 'error') {
      mine.bad.push(`${name} (failing${now ? judged(row, now) : ''})`);
      mine.checks.push(text(row.check_id) || name);
    } else if (lifecycle) {
      if (state === 'ok') mine.ok += 1;
      else mine.unknown.push(`${name} (${state === 'stale' ? 'stopped reporting' : 'no reading'})`);
    }
  }
  return [...by.values()].sort(
    (a, b) => b.bad.length - a.bad.length || b.unknown.length - a.unknown.length || a.product.localeCompare(b.product),
  );
}

/** Only current rows can report a fault. Missing lifecycles cannot establish that any job is in service. */
export function componentTable(found: Record_, now: Date) {
  const wrong = problem(found, now, WHAT);
  if (wrong) return { counted: [], reason: wrong };
  const reason = found.rows.some((row) => row.lifecycle === IN_SERVICE)
    ? undefined
    : `The ${WHAT} has no job in service.`;
  return { counted: count(found, now), reason };
}

/**
 * The table as HTML. A product with nothing ok and nothing wrong reads as not known, never as fine. A table that is
 * unread, old or failed shows only why: its last counts are not shown as current.
 */
export function products(found: Record_, now: Date, table = componentTable(found, now)): string {
  const { counted, reason } = table;
  const heading = reason ? `<p class="problem">${html(reason)}</p>` : head(found, now, WHAT);
  if (!counted.length) return heading;
  // One row per page, in menu order; components whose product is no page's are gathered in one last row by product.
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
        return `<tr><td style="background:#f3f4f6">${name}</td><td colspan="4">No job is mapped to this page yet.</td></tr>`;
      // Every component that needs someone is named; only those that can't be told are cut short.
      const shown = line.unknown.slice(0, NAMED);
      const named = [...line.bad, ...shown];
      const rest =
        line.unknown.length > shown.length ? ` and ${line.unknown.length - shown.length} more with no reading` : '';
      const colour = line.bad.length ? '#fdd8d8' : line.unknown.length ? '#fde9c8' : '#d7f5dd';
      return `<tr><td style="background:${colour}">${name}</td><td>${line.ok}</td><td>${line.bad.length}</td><td>${line.unknown.length}</td><td>${html(named.join(', ') + rest)}</td></tr>`;
    })
    .join('');
  return `${heading}<table><thead><tr><th>Page</th><th>Jobs working</th><th>Failing</th><th>No reading</th><th>Which</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** A long result's first failing line, after any "N of M ok." count, with the whole result one click away. */
export function firstLine(summary: string): Cell {
  const body = summary.replace(/^\d+ of \d+ ok\.\s*/, '');
  const first = body.split(/;\s+/)[0] ?? '';
  const short = first.length > 160 ? `${first.slice(0, 157)}...` : first;
  return short === summary ? summary : { text: short || summary.slice(0, 157), more: summary };
}

/** A job's state in plain words. */
const SAYS: Record<string, string> = {
  ok: 'Working',
  attention: 'Failing',
  error: 'Failing',
  stale: 'Stopped reporting',
};

/** What happens next for a job that is not working, and who does it: the repository that owns the job. */
function next(row: Json): string {
  const owner = text(row.owning_repo) || 'its owner';
  const state = text(row.state);
  if (state === 'attention' || state === 'error')
    return `The ${owner} owner fixes it; what it said is beside it. It clears on its own at the next good run.`;
  return text(row.ran_at)
    ? `Its check stopped reporting. The ${owner} owner finds out why.`
    : `Nothing reports on this job yet, so nobody can tell whether it works. The ${owner} owner adds its check.`;
}

/**
 * One page's jobs: those failing and those with no reading, by name with their last result and the next step; the
 * working ones as a count. `names` are the product names the page covers. The block brings its own heading and a line
 * on how to read it, so every page says the same thing the same way.
 */
export function components(found: Record_, names: string[], now: Date): string {
  const title = '<h2>Jobs behind this page</h2>';
  if (problem(found, now, WHAT)) return `${title}${head(found, now, WHAT)}`;
  const mine = found.rows.filter((row) => text(row.lifecycle) === IN_SERVICE && names.includes(text(row.product)));
  // A page with no job mapped shows no block at all, rather than an empty one.
  if (mine.length === 0) return '';
  const ok = mine.filter((row) => text(row.state) === 'ok').length;
  const rank = (state: string): number => (state === 'error' ? 0 : state === 'attention' ? 1 : 2);
  const rest = mine
    .filter((row) => text(row.state) !== 'ok')
    .sort(
      (a, b) => rank(text(a.state)) - rank(text(b.state)) || text(a.component_id).localeCompare(text(b.component_id)),
    );
  // Jobs judged by one shared check carry its one result: they share a row, so its sentence is not repeated as if
  // each part had everything wrong with the whole.
  const groups = new Map<string, Json[]>();
  for (const row of rest) {
    const key = `${text(row.check_id) || text(row.component_id)}\u0000${text(row.state)}\u0000${text(row.summary)}\u0000${text(row.ran_at) ? 1 : 0}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const rows = [...groups.values()]
    .map((group) => {
      const row = group[0] as Json;
      const failing = ['error', 'attention'].includes(text(row.state));
      const colour = failing ? '#fdd8d8' : '#fde9c8';
      const ran = text(row.ran_at) ? clock(new Date(text(row.ran_at))) : 'never';
      const names = group.map((one) => text(one.component_id)).join(', ');
      const shared = group.length > 1 ? ` (one check: ${text(row.check_id)})` : '';
      const said = text(row.summary) ? cell(firstLine(text(row.summary))) : 'Nothing yet.';
      return `<tr><td style="background:${colour}">${html(names + shared)}</td><td>${html(SAYS[text(row.state)] ?? 'No reading')}</td><td>${html(ran)}</td><td>${said}</td><td>${html(next(row))}</td></tr>`;
    })
    .join('');
  const table = rows
    ? `<table><thead><tr><th>Job</th><th>State</th><th>Last reported</th><th>What it said</th><th>Next step</th></tr></thead><tbody>${rows}</tbody></table>`
    : '';
  const failing = rest.filter((row) => SAYS[text(row.state)] === 'Failing').length;
  const said = `${ok} of ${mine.length} jobs are working; ${failing} failing; ${rest.length - failing} with no reading yet.`;
  const how =
    'A job is one thing that runs on its own for this page: a timer, a scheduled function or a workflow. Working means its last check passed; failing means it failed; no reading means nothing has reported on it, so it is not known to work. Only the ones that are not working are listed.';
  return `${title}<p class="note">${html(how)}</p>${head(found, now, WHAT)}<p>${html(said)}</p>${table}`;
}
