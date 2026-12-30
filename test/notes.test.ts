import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEWEST, notes } from '../src/notes.ts';

const note = (repo: string, rule: string | null, seen: string, problem = 'a point') => ({
  table: 'note',
  repo,
  rule,
  item: `${repo}#1`,
  file: 'src/x.ts',
  line: '3',
  problem,
  model: 'reviewer',
  seen,
});

test('notes are counted by repository and rubric point, a note with no point counts apart, and words are escaped', () => {
  const html = notes([
    note('one', '4c', '2026-12-30T01:00:00Z'),
    note('one', '4c', '2026-12-30T02:00:00Z'),
    note('one', null, '2026-12-30T03:00:00Z', '<script>x</script>'),
    note('two', '1a', '2026-12-30T04:00:00Z'),
  ]);
  assert.match(html, /<th>Repository<\/th><th>1a<\/th><th>4c<\/th><th>No point named<\/th><th>All<\/th>/);
  assert.match(html, /<td>one<\/td><td>0<\/td><td>2<\/td><td>1<\/td><td>3<\/td>/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(notes([]), /Not known: the record has no note rows/);
});

test('the list holds only the newest notes while the counts cover every note', () => {
  const many = Array.from({ length: NEWEST + 1 }, (_, i) =>
    note('one', '4c', `2026-12-30T00:${String(i).padStart(2, '0')}:00Z`),
  );
  const html = notes(many);
  assert.match(html, new RegExp(`The newest ${NEWEST} of ${NEWEST + 1}`));
  assert.match(html, new RegExp(`<td>one</td><td>${NEWEST + 1}</td><td>${NEWEST + 1}</td>`));
  assert.doesNotMatch(html, /2026-12-30 00:00</);
});
