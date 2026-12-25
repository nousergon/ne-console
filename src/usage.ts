/**
 * How much of each subscription's weekly limit is used: one meter per plan, as its meter writes it. A meter that can't
 * be read, says it is stale, or was last read over two hours ago is not known, never its last figure.
 */
import type { Tile } from './blocks.ts';
import { clock, type Json, num, object, stale, text } from './record.ts';
import type { S3 } from './s3.ts';

/** Each plan's meter record, by the name shown. */
export const METERS: [string, string][] = [
  ['Claude', 'ops/checks/claude-plan/current.json'],
  ['Codex', 'ops/checks/codex-plan/current.json'],
];
/** The meters are read about every half hour; past this a figure says nothing about now. */
const METER_MAX_MS = 2 * 3_600_000;

export type Meters = { name: string; found: Json }[];

export async function meters(s3: S3 | undefined): Promise<Meters> {
  return Promise.all(
    METERS.map(async ([name, key]) => {
      try {
        return { name, found: s3 ? object(JSON.parse(await s3.get(key))) : {} };
      } catch {
        return { name, found: {} };
      }
    }),
  );
}

/** One plan's weekly use at `now`, or why it is not known. */
export function weekly(found: Json, now: Date, name: string): { used?: number; resets?: Date; problem?: string } {
  const meter = object(found.meter);
  const week = object(found.weekly);
  const problem =
    stale(meter, now, METER_MAX_MS, `${name} meter`) ??
    (meter.stale === false ? undefined : `The ${name} meter says its reading is stale.`);
  const used = num(week.used_percent);
  const resets = new Date(text(week.resets_at));
  if (problem) return { problem };
  if (used === undefined || Number.isNaN(resets.getTime()))
    return { problem: `The ${name} meter has no weekly figure.` };
  return { used, resets };
}

/** The Home tile: each plan's share of its weekly limit and when it resets. Figures only, so never green. */
export function tile(found: Meters, now: Date): Tile & { problems: string[] } {
  const each = found.map(({ name, found: one }) => ({ name, ...weekly(one, now, name) }));
  const problems = each.flatMap((one) => (one.problem ? [one.problem] : []));
  return {
    label: 'Weekly model limits used',
    value: each.map((one) => `${one.name} ${one.used === undefined ? '–' : `${Math.round(one.used)}%`}`).join(', '),
    note: each
      .filter((one) => one.resets)
      .map((one) => `${one.name} resets ${clock(one.resets)}`)
      .join('; '),
    tone: problems.length ? 'unknown' : 'plain',
    problems,
  };
}
