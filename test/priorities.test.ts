import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, SHOWN } from '../src/priorities.ts';
import type { Json } from '../src/record.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-12-30T18:00:00Z');
const at = new Date(now.getTime() - 600_000).toISOString();
const track = (id: string, rank: number, fields: Json = {}): Json => ({
  table: 'track',
  track: id,
  title: `Track ${id}`,
  url: `https://github.com/example/plans/issues/${id.slice(6)}`,
  state: 'open',
  rank,
  goal: `Goal of ${id}.`,
  focus: false,
  priorities: [{ text: `First of ${id}`, state: 'open' }],
  ...fields,
});
const cycle = (n: number, of: string, fields: Json = {}): Json => ({
  table: 'cycle',
  milestone: '7-day plan 2026-12-28',
  starts: '2026-12-28T16:00:00Z',
  due: '2027-01-03',
  item: `a#${n}`,
  title: `Issue ${n}`,
  url: `https://github.com/example/a/issues/${n}`,
  track: of,
  state: 'open',
  closed_at: null,
  added: false,
  ...fields,
});
const view = (tracks: Json[], week: Json[] = []) =>
  text(page({ plan: { generated_utc: at, rows: tracks }, week: { generated_utc: at, rows: week } }, now));

test('focus tracks come first with their week issues and score, and a week outside 3 to 5 focus tracks is red', () => {
  const tracks = [track('plans#4', 4), track('plans#1', 1, { focus: true }), track('plans#2', 2, { focus: true })];
  const out = view(tracks, [
    cycle(1, 'plans#1', { state: 'finished', closed_at: at }),
    cycle(2, 'plans#1'),
    cycle(3, 'plans#4'),
  ]);
  assert.ok(out.indexOf('Track plans#1') < out.indexOf('Track plans#2'));
  assert.ok(out.indexOf('## Waiting tracks') < out.indexOf('Track plans#4'));
  assert.match(out, /This week: 1 of 2 expected issues finished \(50%\)/);
  assert.match(out, /- Focus tracks this week: 2 \(target 3 to 5\) \[RED\]/);
  assert.match(out, /- Week's issues outside the focus tracks: 1 \(of 3 on 7-day plan 2026-12-28\) \[RED\]/);
});

test('only the first open priorities show, the rest go behind more, and done ones are counted not listed', () => {
  const many = Array.from({ length: SHOWN + 2 }, (_, i) => ({ text: `Step ${i + 1}`, state: 'open' }));
  const html = page(
    {
      plan: {
        generated_utc: at,
        rows: [track('plans#1', 1, { priorities: [{ text: 'Old step', state: 'done' }, ...many] })],
      },
    },
    now,
  );
  assert.match(html, /<summary>2 more<\/summary>/);
  assert.doesNotMatch(html, /Old step/);
  assert.match(html, /1 done or dropped/);
});

test('a link in a priority is kept only for https, and every text is escaped', () => {
  const html = page(
    {
      plan: {
        generated_utc: at,
        rows: [
          track('plans#1', 1, {
            title: '<b>x</b>',
            priorities: [
              { text: 'See [the spec](https://example.com/spec) now', state: 'open' },
              { text: 'Bad [link](javascript:alert(1)) <script>', state: 'open' },
            ],
          }),
        ],
      },
    },
    now,
  );
  assert.match(html, /<a href="https:\/\/example.com\/spec"[^>]*>the spec<\/a>/);
  assert.doesNotMatch(html, /javascript:|<script>|<b>x/);
});

test('a track without goal, priorities or focus field reads as not known or missing, never as fine', () => {
  const out = view([track('plans#1', 1, { goal: null, priorities: undefined, focus: undefined })]);
  assert.match(out, /No goal written yet/);
  assert.match(out, /Not known: the record has no priorities for this track/);
  assert.match(out, /- Focus tracks this week: – \(target 3 to 5\) \[AMBER, not known\]/);
  assert.match(out, /- Open tracks without a goal: 1 \(of 1 open tracks\) \[RED\]/);
  assert.match(text(page({ plan: {}, week: {} }, now)), /The priorities are not known/);
});

test('an unread week or track record, or an unknown focus, is never shown as an empty week or a counted list', () => {
  const tracks = [track('plans#1', 1, { focus: true }), track('plans#2', 2, { focus: undefined })];
  const stale = text(page({ plan: { generated_utc: at, rows: tracks }, week: {} }, now));
  assert.match(stale, /Not known: this week's issues, because/);
  assert.doesNotMatch(stale, /expected issues finished/);
  const unsure = view(tracks, [cycle(1, 'plans#2')]);
  assert.match(
    unsure,
    /- Week's issues outside the focus tracks: – \(of 1 on 7-day plan 2026-12-28; which tracks are in focus is not known\) \[AMBER, not known\]/,
  );
  assert.match(unsure, /Not known: whether this track is in focus/);
  const old = text(page({ plan: { generated_utc: '2026-12-29T00:00:00Z', rows: tracks }, week: {} }, now));
  assert.match(old, /The priorities are not known/);
  assert.doesNotMatch(old, /open tracks|Waiting tracks|Track plans/);
});

test('once any track has priorities, an open track without them is hidden and counted', () => {
  const out = view([track('plans#1', 1), track('plans#2', 2, { priorities: null })]);
  assert.match(out, /Track plans#1/);
  assert.doesNotMatch(out, /Track plans#2/);
  assert.match(out, /1 open track has no priorities written and is not shown/);
});

test('hidden tracks still count in every check: a hidden focus track keeps its issues in focus, a hidden goal-less track is red', () => {
  const tracks = [track('plans#1', 1), track('plans#2', 2, { priorities: null, focus: true, goal: null })];
  const out = view(tracks, [cycle(1, 'plans#2')]);
  assert.doesNotMatch(out, /Track plans#2/);
  assert.match(out, /- Focus tracks this week: 1 /);
  assert.match(out, /- Open tracks without a goal: 1 \(of 2 open tracks\) \[RED\]/);
  assert.match(out, /- Week's issues outside the focus tracks: 0 /);
});
