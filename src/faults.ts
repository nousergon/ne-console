/**
 * Open faults by treatment and age, from the alert catalog's hourly load: one row per open fault, and the load's own
 * verdict beside it. A table the load did not vouch for is not known, never "no faults".
 */
import { type Tone, table } from './blocks.ts';
import { html } from './page.ts';
import { instant, type Json, list, num, sameRun, stale, text, waitsForProof } from './record.ts';
import { LEDGER_STEPS } from './work.ts';

export const ROWS = 'ops/checks/alerts-catalog-load/rows.json';
export const MESSAGES = 'ops/checks/alerts-catalog-load/messages.json';
export const CHECK = 'ops/checks/alerts-catalog-load/latest.json';
/** The load runs hourly; a table older than this has missed more than two runs. */
const MAX_MS = 3 * 3_600_000;
const OLDEST = 5;
/** Each treatment in plain words, in the order the table lists them. */
const TREATMENTS: [string, string][] = [
  ['unrouted', 'No treatment yet'],
  ['incident', 'Incident open'],
  ['person', 'Needs a person'],
  ['fix', 'Being fixed'],
  ['fix-alert', 'Alert being fixed'],
  ['waiting', 'Waiting until a date'],
];
/** What happens next for a fault of each treatment, and who does it; Home's overnight block says the same. */
const NEXT: Record<string, string> = {
  unrouted: 'Nobody owns it yet: the alert sorter must give it an owner.',
  incident: 'Incident: the owning thread works on it now.',
  person: 'A person acts: the owning thread, or you if it is an ask.',
  fix: 'The owning thread fixes the cause; it clears at the next good run.',
  'fix-alert': 'The alert itself is wrong: the owning thread fixes the check.',
  waiting: 'Nobody yet: it is watched until its date, as most clear on their own.',
};
/** The next step for a treatment; one this console does not know is named, never guessed. */
export const nextStep = (treatment: string): string =>
  NEXT[treatment] ?? `Not known: the alert sorter gave it "${treatment || 'nothing'}".`;
const BANDS: [string, (hours: number) => boolean][] = [
  ['Under 1 day', (h) => h < 24],
  ['1 to 7 days', (h) => h >= 24 && h < 168],
  ['Over 7 days', (h) => h >= 168],
];

export type Faults = { rows: Json; check: Json; messages?: Json };

function messages(found: Json | undefined, now: Date): string {
  const label = 'Telegram messages yesterday that asked nothing of you';
  const unknown = `<p>${label}: unknown.</p>`;
  const at = instant(found?.generated_utc);
  if (at === undefined || at > now.getTime() || now.getTime() - at > MAX_MS) return unknown;
  const byDay = new Map<string, number[]>();
  for (const row of list(found?.rows)) {
    const day = text(row.day);
    if (instant(`${day}T00:00:00Z`) === undefined || byDay.has(day)) return unknown;
    const counts = [row.telegram_delivered, row.asked_nothing, row.asked_action, row.not_known];
    if (!counts.every((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) return unknown;
    const [sent] = counts;
    if (sent === undefined || counts.slice(1, 3).some((n) => n > sent)) return unknown;
    byDay.set(day, counts);
  }
  if (!byDay.size) return unknown;
  // Step through Pacific date labels in UTC so a 23- or 25-hour day still counts once.
  const date = new Date(now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }));
  const week = Array.from({ length: 7 }, () => {
    date.setUTCDate(date.getUTCDate() - 1);
    const day = date.toISOString().slice(0, 10);
    return { day, counts: byDay.get(day) };
  });
  const [sent, nothing, , unclassified] = week[0]?.counts ?? [];
  const note = unclassified ? ` (${unclassified} not known)` : '';
  const line = sent === undefined ? unknown : `<p>${label}: ${nothing} of ${sent}${note}.</p>`;
  return (
    line +
    table(
      ['Day', 'Sent', 'Asked nothing', 'Asked for an action', 'Not known'],
      week.map(({ day, counts }) => ({ cells: [day, ...(counts?.map(String) ?? ['–', '–', '–', '–'])] })),
      'No message counts are known.',
    )
  );
}

/** Why the table cannot be trusted now, or undefined when it can. */
function problem(found: Faults, now: Date): string | undefined {
  const old = stale(found.rows, now, MAX_MS, 'open-faults table');
  if (old) return old;
  if (!Array.isArray(found.rows.rows)) return 'The open-faults table has no rows list.';
  if (stale(found.check, now, MAX_MS, 'alert catalog load') !== undefined)
    return 'The alert catalog load has not reported recently.';
  if (!['ok', 'attention'].includes(text(found.check.status)))
    return `The alert catalog load says ${text(found.check.status) || 'nothing'}.`;
  if (!Array.isArray(found.check.findings))
    return 'The alert catalog load lists no findings, so its freshness is not known.';
  if (list(found.check.findings).some((one) => /freshness/.test(text(one.key)) && text(one.status) !== 'ok'))
    return 'The alert catalog load is behind, so open faults may be missing.';
  if (!sameRun(found.rows.generated_utc, found.check.ran_at))
    return 'The open-faults table is not from the run the alert catalog load vouched for.';
  const broken = (found.rows.rows as unknown[]).filter(
    (row) =>
      typeof row !== 'object' || row === null || Array.isArray(row) || typeof (row as Json).age_hours !== 'number',
  ).length;
  if (broken) return `${broken} open-fault row${broken === 1 ? ' is' : 's are'} not whole (no age in hours).`;
  return undefined;
}

const days = (hours: number): string => (hours < 24 ? `${Math.round(hours)} h` : `${Math.floor(hours / 24)} days`);

const issue = (value: unknown): string | undefined =>
  /^https?:\/\/github\.com\/([\w-]+\/(?!\.{1,2}\/)[\w.-]+\/issues\/[1-9]\d*)\/?(?:[?#].*)?$/i
    .exec(text(value).trim())?.[1]
    ?.toLowerCase();

function withoutRepair(rows: Json[], at: number, ledger?: Json[]) {
  if (!ledger) return undefined;
  const states = new Map<string, string | undefined>();
  for (const row of ledger) {
    if (row.table !== 'item') continue;
    const key = issue(row.url);
    if (!key) continue;
    const usable = Object.hasOwn(LEDGER_STEPS, text(row.state));
    const state = waitsForProof(row) ? 'proof' : text(row.state);
    // Conflicting entries cannot vouch for a repair.
    states.set(key, usable && (!states.has(key) || states.get(key) === state) ? state : undefined);
  }
  const counts = { without: 0, under: 0, outside: 0 };
  for (const row of rows) {
    if (row.treatment === 'waiting' && (instant(row.wait_until) ?? -Infinity) > at) continue;
    const key = issue(row.work_link);
    const state = key && states.get(key);
    if (key && state === undefined) counts.outside++;
    else if (state === 'in progress' || state === 'proof') counts.under++;
    else counts.without++;
  }
  return counts;
}

export function block(found: Faults, now: Date, ledger?: Json[]): { html: string; tone: Tone; said: string } {
  const wrong = problem(found, now);
  const rows = list(found.rows.rows);
  const generated = text(found.rows.generated_utc);
  const at = wrong ? undefined : instant(generated);
  const counts = at === undefined ? undefined : withoutRepair(rows, at, ledger);
  let repairs = 'unknown';
  if (counts) {
    repairs = `${counts.without} without a started repair`;
    if (counts.under) repairs += `, ${counts.under} under repair`;
    if (counts.outside) repairs += `, ${counts.outside} with a repair issue that the plan doesn't hold`;
  }
  const line = `<p>Open faults: ${repairs}${at === undefined ? '' : ` (as of ${html(generated)})`}.</p>`;
  const summary = line + messages(found.messages, now);
  if (wrong)
    return {
      html: `${summary}<p>${html(wrong)} Open faults are not known.</p>`,
      tone: 'unknown',
      said: 'open faults are not known',
    };
  const hours = (row: Json): number => num(row.age_hours) ?? 0;
  const known = new Set(TREATMENTS.map(([key]) => key));
  const kinds: [string, string][] = [
    ...TREATMENTS,
    ...[...new Set(rows.map((row) => text(row.treatment)).filter((key) => !known.has(key)))].map(
      (key): [string, string] => [key, key || 'not given'],
    ),
  ];
  // A treatment that is missing or not one the table knows is no treatment: it needs someone like one never routed.
  const routed = (key: string): boolean => known.has(key) && !['unrouted', 'incident'].includes(key);
  const urgent = rows.filter((row) => !routed(text(row.treatment)));
  const tone: Tone = urgent.length ? 'bad' : 'good';
  const grid = table(
    ['Treatment', ...BANDS.map(([name]) => name), 'All', 'Next step'],
    kinds
      .map(([key, name]) => {
        const mine = rows.filter((row) => text(row.treatment) === key);
        return { mine, name, key };
      })
      .filter(({ mine }) => mine.length)
      .map(({ mine, name, key }) => ({
        cells: [
          name,
          ...BANDS.map(([, inBand]) => String(mine.filter((row) => inBand(hours(row))).length)),
          String(mine.length),
          nextStep(key),
        ],
        ...(routed(key) ? {} : { tone: 'bad' as Tone }),
      })),
    'No fault is open.',
  );
  const name = new Map(kinds);
  const oldest = table(
    ['Job', 'What is wrong', 'Treatment', 'Open for', 'Next step', 'Issue'],
    [...rows]
      .sort((a, b) => hours(b) - hours(a))
      .slice(0, OLDEST)
      .map((row) => ({
        cells: [
          text(row.component),
          text(row.condition),
          `${name.get(text(row.treatment)) ?? text(row.treatment)}${text(row.wait_until) ? ` (until ${text(row.wait_until)})` : ''}`,
          days(hours(row)),
          nextStep(text(row.treatment)),
          text(row.work_link) ? { text: 'issue', href: text(row.work_link) } : '–',
        ],
      })),
    'No fault is open.',
  );
  return {
    html: `${summary}${grid}${rows.length ? `<h3>Oldest ${Math.min(OLDEST, rows.length)}</h3>${oldest}` : ''}`,
    tone,
    said: urgent.length
      ? `${urgent.length} open fault${urgent.length === 1 ? '' : 's'} with no known treatment or an open incident`
      : `${rows.length} open fault${rows.length === 1 ? '' : 's'}, each with a treatment`,
  };
}
