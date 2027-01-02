/** Weekly snapshots from the ledger. Closed sprints keep their own tracks, priorities and issue ages. */
import { type Cell, table, top } from './blocks.ts';
import { pacific, plans } from './cycle.ts';
import { away, html } from './page.ts';
import { PLAN_MAX_MS, planTime, score } from './plan.ts';
import { fresh, instant, type Json, list, object, text } from './record.ts';

export const SPRINTS = 'ops/checks/issue-ledger/sprints.json';
const COUNTS = [
  'planned',
  'added',
  'finished',
  'not_planned',
  'moved',
  'left',
  'open',
  'ad_hoc',
  'ad_hoc_finished',
] as const;
type Counts = Record<(typeof COUNTS)[number], number>;
type Sprint = Json & { counts: Counts; tracks: Json[]; items: Json[]; ad_hoc: Json[] };
const optional = (value: unknown) => value === null || typeof value === 'string';
const date = (value: unknown) => instant(`${text(value)}T00:00:00Z`) !== undefined;
const named = (row: Json) => !!text(row.title).trim() && typeof row.url === 'string';

function valid(row: Json): row is Sprint {
  const counts = object(row.counts);
  if (
    !named(row) ||
    !text(row.week) ||
    instant(row.starts) === undefined ||
    !date(row.due) ||
    (row.closed_at !== null && instant(row.closed_at) === undefined) ||
    !optional(row.retro) ||
    !optional(row.note) ||
    !COUNTS.every((key) => Number.isSafeInteger(counts[key]) && Number(counts[key]) >= 0) ||
    !Array.isArray(row.tracks) ||
    !Array.isArray(row.items) ||
    !Array.isArray(row.ad_hoc)
  )
    return false;

  const tracks = new Set<string>();
  for (const track of list(row.tracks)) {
    const key = text(track.track);
    if (
      !key ||
      tracks.has(key) ||
      !named(track) ||
      typeof track.focus !== 'boolean' ||
      typeof track.goal !== 'string' ||
      !optional(track.by_sunday) ||
      !Array.isArray(track.priorities) ||
      !list(track.priorities).every((p) => text(p.text) && ['open', 'done', 'dropped'].includes(text(p.state)))
    )
      return false;
    tracks.add(key);
  }
  const departed = ['moved', 'left'];
  const seen = new Map<string, string>();
  const issue = (one: Json, adHoc = false) => {
    const key = text(one.item);
    const previous = seen.get(key);
    if (!key || (previous !== undefined && !(adHoc && departed.includes(previous)))) return false;
    seen.set(key, text(one.state));
    return named(one) && optional(one.why) && optional(one.track);
  };
  const states = ['open', 'finished', 'not planned'];
  return (
    list(row.items).every(
      (one) =>
        issue(one) &&
        typeof one.added === 'boolean' &&
        typeof one.was_ad_hoc === 'boolean' &&
        [...states, ...departed].includes(text(one.state)),
    ) &&
    list(row.ad_hoc).every(
      (one) =>
        issue(one, true) &&
        date(one.opened) &&
        typeof one.begun === 'boolean' &&
        states.includes(text(one.state)) &&
        (one.verdict === null || one.verdict === 'planned' || one.verdict === 'ad hoc'),
    )
  );
}

function link(row: Json): string {
  const url = URL.parse(text(row.url));
  const title = text(row.title);
  return url?.protocol === 'https:' && !url.username && !url.password ? away(url.href, title) : html(title);
}

const share = (finished: number, total: number) => (total ? `${Math.round((100 * finished) / total)}%` : 'not known');

function issues(items: Json[]): string {
  return items
    .map((one) => {
      const state = one.state === 'not planned' ? 'dropped' : text(one.state);
      const reason = state === 'dropped' || state === 'moved' ? ` — ${text(one.why).trim() || 'no reason given'}` : '';
      return `<li>${link(one)} — ${html(state + (one.was_ad_hoc ? ' (began ad hoc)' : '') + reason)}</li>`;
    })
    .join('');
}

function tracks(row: Sprint): string {
  const byTrack = Map.groupBy(row.items, (one) => text(one.track));
  const keys = new Set(row.tracks.map((track) => track.track));
  const other = [...byTrack].filter(([key]) => key && !keys.has(key)).sort(([a], [b]) => a.localeCompare(b));
  const block = (track: Json) => {
    const items = byTrack.get(text(track.track)) ?? [];
    const planned = items.filter((one) => !one.added).length;
    const finished = items.filter((one) => one.state === 'finished').length;
    const priorities = list(track.priorities).map((p) => `<li>${html(text(p.text))} — ${html(text(p.state))}</li>`);
    return [
      `<details><summary>${link(track)} — ${html(`${planned} planned, ${finished} finished`)}`,
      `<br>What should be true by Sunday: ${html(text(track.by_sunday) || 'not written')}</summary>`,
      `<ul>${issues(items)}</ul><p>Goal: ${html(text(track.goal))}</p>`,
      `<ul>${priorities.join('')}</ul></details>`,
    ].join('');
  };
  const small = row.tracks.filter((track) => !track.focus);
  const loose = byTrack.get('');
  return [
    ...row.tracks.filter((track) => track.focus).map(block),
    small.length ? '<h3>Small jobs</h3>' : '',
    ...small.map(block),
    other.length ? '<h3>Other tracks</h3>' : '',
    ...other.map(([key, items]) => `<h4>${html(key)}</h4><ul>${issues(items)}</ul>`),
    loose ? `<h3>Not on a track</h3><ul>${issues(loose)}</ul>` : '',
  ].join('');
}

/** A sprint that is still running: a row per track with its counts. Plan lists its items, so they aren't here too. */
function running(row: Sprint): string {
  const byTrack = Map.groupBy(row.items, (one) => text(one.track));
  const https = (one: Json): Cell => {
    const url = URL.parse(text(one.url));
    return url?.protocol === 'https:' && !url.username && !url.password
      ? { text: text(one.title), href: url.href }
      : text(one.title);
  };
  const rows = row.tracks.map((track) => {
    const items = byTrack.get(text(track.track)) ?? [];
    const planned = items.filter((one) => !one.added).length;
    const finished = items.filter((one) => one.state === 'finished').length;
    return { cells: [https(track), String(planned), String(finished)] as Cell[] };
  });
  return [
    table(['Track', 'Planned', 'Finished'], rows, 'No track in this sprint.'),
    '<p><a href="/p/plan">Its items are on the Plan page</a></p>',
  ].join('');
}

function beside(row: Sprint, now: Date): string {
  const { ad_hoc, ad_hoc_finished, finished } = row.counts;
  const total = finished + ad_hoc_finished;
  const end = Date.parse(pacific(instant(row.closed_at) ?? now));
  const entries = row.ad_hoc.toSorted((a, b) => text(a.opened).localeCompare(text(b.opened)));
  const group = (title: string, verdict: string | null) => {
    const lines = entries
      .filter((one) => one.verdict === verdict)
      .map((one) => {
        const days = (end - Date.parse(text(one.opened))) / 86_400_000;
        const age = one.state === 'finished' ? '' : ` for ${days} day${days === 1 ? '' : 's'}`;
        const track = verdict === 'planned' ? ` — ${text(one.track) || 'no track'}` : '';
        const why = one.why ? ` — ${text(one.why)}` : '';
        return `<li>${link(one)} — ${html(text(one.state) + age + track + why)}</li>`;
      });
    return `<h4>${html(title)}</h4><ul>${lines.join('')}</ul>`;
  };
  return [
    `<h3>${html(`Beside the plan: ${ad_hoc} issues, ${ad_hoc_finished} finished, ${share(ad_hoc_finished, total)} of the ${total} finished`)}</h3>`,
    group('Should have been planned', 'planned'),
    group('Rightly ad hoc', 'ad hoc'),
    group('Not judged yet', null),
  ].join('');
}

function namesWeek(title: string, week: string): boolean {
  for (let i = title.indexOf(week); i !== -1; i = title.indexOf(week, i + 1)) {
    if (!/\w/.test(title[i - 1] ?? '') && !/\w/.test(title[i + week.length] ?? '')) return true;
  }
  return false;
}

function sprint(row: Sprint, now: Date, result: ReturnType<typeof score> | undefined): string {
  const c = row.counts;
  const total = c.planned + c.added;
  const title = text(row.title);
  const week = text(row.week);
  const start = Date.parse(text(row.starts));
  const due = text(row.due);
  const dates = title.includes(pacific(start)) && title.includes(due) ? '' : `: ${planTime(start)} to ${due}`;
  const balanced = total === c.finished + c.not_planned + c.moved + c.left + c.open;
  return [
    `<h2>${namesWeek(title, week) ? '' : `${html(week)} — `}${link(row)}${html(dates)}</h2>`,
    dates ? '' : `<p>Started ${html(planTime(start))}</p>`,
    row.closed_at === null ? '<p>(still running)</p>' : '',
    `<p>${html(`All items: ${c.finished} finished, ${c.not_planned} dropped, ${c.moved} moved, ${c.left} left, ${c.open} open`)}</p>`,
    balanced ? '' : '<p class="problem">The counts disagree.</p>',
    `<p>${html(result?.summary ?? 'Plan score not known.')}</p>`,
    row.retro === null ? '' : `<p>Retro: ${html(text(row.retro))}</p>`,
    row.note === null ? '' : `<p>Note: ${html(text(row.note))}</p>`,
    ...(row.closed_at === null ? [running(row)] : [tracks(row), beside(row, now)]),
  ].join('');
}

export function snapshots(found: Json = {}, now: Date, week?: Json) {
  // Only the ledger's generation time sets the two-hour deadline.
  const source = Object.keys(found).length ? { generated_utc: found.generated_utc, rows: found.rows } : {};
  const record = fresh(source, now, PLAN_MAX_MS, 'sprints record', { rows: 'list' });
  const written = instant(record.value.generated_utc);
  const rows = list(record.value.rows);
  const starts = new Set(rows.map((row) => instant(row.starts)));
  const ordered =
    written !== undefined &&
    written <= now.getTime() &&
    rows.every(valid) &&
    new Set(rows.map((row) => row.week)).size === rows.length &&
    starts.size === rows.length &&
    rows.filter((row) => row.closed_at === null).length <= 1
      ? rows.sort(
          (a, b) =>
            Number(b.closed_at === null) - Number(a.closed_at === null) ||
            Date.parse(text(b.starts)) - Date.parse(text(a.starts)),
        )
      : undefined;
  const problem = record.problem ?? (ordered ? undefined : 'The sprints record is malformed.');
  // An explicit expiry can shorten the cycle's lifetime, but cannot extend the ledger's two-hour limit.
  const generated = instant(week?.generated_utc);
  const current = generated !== undefined && generated <= now.getTime() && now.getTime() - generated <= PLAN_MAX_MS;
  const read = plans(current ? week : undefined, now, PLAN_MAX_MS);
  // The ledger can give a sprint and its milestone different labels. Both records have unique start instants.
  const scores = new Map(
    read.plans.filter((plan) => ordered && starts.has(plan.starts)).map((plan) => [plan.starts, score(plan.entries)]),
  );
  return { ordered, problem, read, scores };
}

export function page(found: Json, now: Date, week?: Json): string {
  const { ordered, problem, read, scores } = snapshots(found, now, week);
  const result = (row: Sprint) => scores.get(Date.parse(text(row.starts)));
  const last = ordered?.find((row) => row.closed_at !== null);
  const head = top(
    problem ? 'The sprints are not known.' : 'Weekly plans and results.',
    'plain',
    [
      { label: 'Sprints recorded', value: ordered ? String(ordered.length) : 'not known' },
      {
        label: 'Finished last sprint',
        value: last ? (result(last)?.value ?? 'not known') : ordered ? 'none ended yet' : 'not known',
      },
    ],
    { problems: [problem, read.problem] },
  );
  return head + (ordered?.map((row) => sprint(row, now, result(row))).join('') ?? '');
}
