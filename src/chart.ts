/**
 * A line chart as inline SVG: a few series over dates, a zero line when the values cross it, the first and last
 * date, the range of values, and a legend with each series' newest value. Drawn on the server, so a page needs no
 * script and no chart library. Every label goes through `html`.
 */
import { html } from './page.ts';

export type Series = { name: string; points: [string, number][]; colour?: string };
/** A dated event drawn as a dashed upright line, such as a new model taking over. */
export type Mark = { day: string; label: string };
/** Distinct for colour-blind readers and on white; the first series is the subject, the rest compare. */
const COLOURS = ['#1f5fbf', '#d9822b', '#7a7a7a', '#2a9d5c', '#b03a8c'];
const WIDTH = 640;
const HEIGHT = 180;
const PAD = { left: 44, right: 8, top: 8, bottom: 20 };

const number = (value: number, unit: string): string =>
  `${Math.abs(value) >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)}${unit}`;

/** `unit` follows each number, such as `%`. `fromZero` false fits the scale to the values, for counts that move little. A chart with no point at all says so instead of drawing axes. */
export function line(title: string, series: Series[], unit = '', marks: Mark[] = [], fromZero = true): string {
  const drawn = series.filter((one) => one.points.length > 0);
  if (drawn.length === 0) return `<figure><figcaption>${html(title)}</figcaption><p>No points yet.</p></figure>`;
  const days = [...new Set(drawn.flatMap((one) => one.points.map(([day]) => day)))].sort();
  if (days.length < 2)
    return `<figure><figcaption>${html(title)}</figcaption><p>One day so far (${html(days[0] ?? '')}): ${drawn
      .map((one) => `${html(one.name)} ${html(number(one.points[0]?.[1] ?? 0, unit))}`)
      .join(', ')}. The line starts with the second day.</p></figure>`;
  const values = drawn.flatMap((one) => one.points.map(([, value]) => value));
  const low = Math.min(...(fromZero ? [0] : []), ...values);
  const high = Math.max(...(fromZero ? [0] : []), ...values);
  const span = high - low || 1;
  const x = (day: string): number =>
    PAD.left + ((WIDTH - PAD.left - PAD.right) * days.indexOf(day)) / Math.max(1, days.length - 1);
  const y = (value: number): number => PAD.top + ((HEIGHT - PAD.top - PAD.bottom) * (high - value)) / span;
  const paths = drawn
    .map((one, index) => {
      const colour = one.colour ?? COLOURS[index % COLOURS.length];
      const d = one.points.map(([day, value], at) => `${at ? 'L' : 'M'}${x(day).toFixed(1)},${y(value).toFixed(1)}`);
      return `<path d="${d.join('')}" fill="none" stroke="${colour}" stroke-width="${index ? 1.2 : 2}"/>`;
    })
    .join('');
  const zero =
    low < 0 && high > 0
      ? `<line x1="${PAD.left}" x2="${WIDTH - PAD.right}" y1="${y(0)}" y2="${y(0)}" stroke="#bbb" stroke-dasharray="3 3"/>`
      : '';
  const axis = `<text x="${PAD.left - 4}" y="${PAD.top + 8}" text-anchor="end">${html(number(high, unit))}</text><text x="${PAD.left - 4}" y="${HEIGHT - PAD.bottom}" text-anchor="end">${html(number(low, unit))}</text><text x="${PAD.left}" y="${HEIGHT - 4}">${html(days[0] ?? '')}</text><text x="${WIDTH - PAD.right}" y="${HEIGHT - 4}" text-anchor="end">${html(days.at(-1) ?? '')}</text>`;
  const drawnMarks = marks
    .map((mark) => ({ mark, at: days.find((one) => one >= mark.day) }))
    .filter((found): found is { mark: Mark; at: string } => found.at !== undefined)
    .map(
      ({ mark, at }, index) =>
        `<line x1="${x(at)}" x2="${x(at)}" y1="${PAD.top}" y2="${HEIGHT - PAD.bottom}" stroke="#9a6" stroke-dasharray="2 3"/><text x="${x(at) + 2}" y="${PAD.top + 10 + 11 * (index % 4)}" fill="#5a7a40">${html(mark.label)}</text>`,
    )
    .join('');
  const legend = drawn
    .map((one, index) => {
      const colour = one.colour ?? COLOURS[index % COLOURS.length];
      const last = one.points.at(-1)?.[1];
      return `<span><i style="background:${colour}"></i>${html(one.name)}${last === undefined ? '' : ` ${html(number(last, unit))}`}</span>`;
    })
    .join('');
  return `<figure><figcaption>${html(title)}</figcaption><svg viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${html(title)}">${zero}${drawnMarks}${paths}${axis}</svg><div class="legend">${legend}</div></figure>`;
}
