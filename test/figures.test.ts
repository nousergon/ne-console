import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AGENTS } from '../src/gen.ts';

/** One tile's label as the source writes it: fixed text, or a template's fixed head and tail. */
type Label = { head: string; tail: string; exact: boolean };
type Entry = {
  page: string;
  label?: string;
  label_prefix?: string;
  label_suffix?: string;
  unit: string;
  check?: string;
  why?: string;
  sources?: Record<string, string>;
  sql?: string;
};

/** The page each module's tiles show on, where it is not the module's own name. */
const PAGE: Record<string, string> = { usage: 'home', rebuild: 'crucible' };
/**
 * A tile is an object whose `label` is followed by its `value`, written out or as shorthand (`{ label, value }`). Its
 * label must be literal text or a template: a shorthand or a variable can't be read here, so it fails.
 */
const TILE = /\blabel(?::\s*((?:'[^']*'|"[^"]*"|`[^`]*`|[^,'"`\n])+?))?,\s*(?:value\b|\.\.\.)/g;
const LITERAL = /'([^']*)'|"([^"]*)"|`([^`]*)`/g;

function tiles(): { page: string; labels: Label[]; at: string }[] {
  const found: { page: string; labels: Label[]; at: string }[] = [];
  for (const file of readdirSync('src').filter((name) => name.endsWith('.ts'))) {
    const module = file.slice(0, -3);
    const source = readFileSync(`src/${file}`, 'utf8');
    for (const match of source.matchAll(TILE)) {
      const labels = [...(match[1] ?? '').matchAll(LITERAL)].map((one): Label => {
        if (one[3] === undefined) return { head: one[1] ?? one[2] ?? '', tail: '', exact: true };
        const parts = one[3].split(/\$\{[^}]*\}/);
        return parts.length === 1
          ? { head: one[3], tail: '', exact: true }
          : { head: parts[0] ?? '', tail: parts.at(-1) ?? '', exact: false };
      });
      const pages = module === 'gen' ? AGENTS.map((agent) => agent.slug) : [PAGE[module] ?? module];
      for (const page of pages) found.push({ page, labels, at: `src/${file}: ${match[1] ?? 'label (shorthand)'}` });
    }
  }
  return found;
}

const matches = (entry: Entry, label: Label): boolean =>
  entry.label !== undefined
    ? label.exact && label.head === entry.label
    : entry.label_prefix !== undefined
      ? label.head.startsWith(entry.label_prefix)
      : entry.label_suffix !== undefined && !label.exact && label.tail.endsWith(entry.label_suffix);

const entries = (): Entry[] => JSON.parse(readFileSync('ne_console/figures.json', 'utf8')).figures;

test('a tile with no stated source of truth in figures.json fails, so a new tile cannot ship unchecked', () => {
  const all = entries();
  const missing = tiles().flatMap((tile) =>
    tile.labels.length === 0
      ? [`${tile.at}: its label is not literal text, so no entry can name it`]
      : tile.labels
          .filter((label) => !all.some((entry) => entry.page === tile.page && matches(entry, label)))
          .map((label) => `${tile.page}: "${label.head}${label.exact ? '' : '…'}${label.tail}" has no entry`),
  );
  assert.deepEqual(missing, []);
});

test('an entry that names no tile, or a prefix that names two tiles on its page, fails', () => {
  const all = tiles();
  const wrong = entries().flatMap((entry) => {
    const named = all.filter((tile) => tile.page === entry.page && tile.labels.some((label) => matches(entry, label)));
    const name = entry.label ?? entry.label_prefix ?? entry.label_suffix;
    return named.length === 0
      ? [`${entry.page}: "${name}" names no tile`]
      : named.length > 1 && entry.label === undefined
        ? [`${entry.page}: "${name}" names ${named.length} tiles`]
        : [];
  });
  assert.deepEqual(wrong, []);
});

const SCRIPT_FIELDS = ['check', 'page', 'label', 'unit', 'sources', 'sql', 'tolerance'];

function entryErrors(entry: Entry): string[] {
  const name = `${entry.page}: ${entry.label ?? entry.label_prefix ?? entry.label_suffix}`;
  if (!['usd', 'pct', 'count', 'fraction', 'text'].includes(entry.unit)) return [`${name}: unit ${entry.unit}`];
  if (entry.check === 'judged') return entry.why ? [] : [`${name}: judged with no why`];
  if (entry.check !== 'script') return [`${name}: missing or unknown check`];
  if (Object.keys(entry).some((field) => !SCRIPT_FIELDS.includes(field))) return [`${name}: unknown script field`];
  if (!entry.sql || !entry.sources || Object.keys(entry.sources).length === 0) return [`${name}: no sql or sources`];
  return Object.keys(entry.sources)
    .filter((source) => !new RegExp(`\\b${source}(_doc)?\\b`).test(entry.sql ?? ''))
    .map((source) => `${name}: source ${source} is never read`);
}

test('a scripted figure gives one query that reads every source it names, and a judged one says why', () => {
  assert.deepEqual(entries().flatMap(entryErrors), []);
});

test('a missing or unknown check and an extra script field name the offending figure', () => {
  const tile = { page: 'example', label: 'Calls', unit: 'count' };
  assert.deepEqual(entryErrors(tile), ['example: Calls: missing or unknown check']);
  assert.deepEqual(entryErrors({ ...tile, check: 'judgement', why: 'manual' }), [
    'example: Calls: missing or unknown check',
  ]);
  const script = { ...tile, check: 'script', sources: { calls: 'calls.json' }, sql: 'SELECT count(*) FROM calls' };
  assert.deepEqual(entryErrors({ ...script, why: 'manual' }), ['example: Calls: unknown script field']);
});

test('a text figure cannot declare a numeric tolerance', () => {
  const wrong = entries()
    .filter((entry) => entry.unit === 'text' && 'tolerance' in entry)
    .map((entry) => `${entry.page}: ${entry.label ?? entry.label_prefix ?? entry.label_suffix}`);
  assert.deepEqual(wrong, []);
});

for (const { page, label, source, row, field, examples } of [
  {
    page: 'resources',
    label: 'Memory held by services',
    source: 'units',
    row: { kind: 'service', active_state: 'active' },
    field: 'memory_current_bytes',
    examples: [
      [1_293_942_784, '1234 MiB'],
      [1_294_467_071, '1234 MiB'],
      [1_294_467_072, '1235 MiB'],
      [null, null],
      ['1234', null],
    ],
  },
  {
    page: 'router',
    label: 'Slowest 5% take over',
    source: 'usage',
    row: { model: 'ALL', source: 'ALL', category: 'ALL', state: 'complete', day: '2026-01-01' },
    field: 'latency_ms_p95',
    examples: [
      [29_340, '29.3 s'],
      [1_000, '1.0 s'],
      [null, null],
      ['1000', null],
    ],
  },
]) {
  test(`${page}: ${label} returns the page's text without turning a missing reading into zero`, () => {
    const entry = entries().find((entry) => entry.page === page && entry.label === label);
    assert.equal(entry?.unit, 'text');
    assert.ok(entry?.sql);
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE ${source}(j);`);
      const insert = db.prepare(`INSERT INTO ${source} VALUES (?)`);
      const query = db.prepare(entry.sql);
      for (const [value, expected] of examples) {
        db.exec(`DELETE FROM ${source}`);
        insert.run(JSON.stringify({ ...row, [field]: value }));
        assert.deepEqual(
          query.all().map((result) => Object.values(result)),
          [[expected]],
        );
      }
    } finally {
      db.close();
    }
  });
}

test('the sprint query says that no sprint has ended, as the page does, instead of giving no row at all', () => {
  const entry = entries().find((entry) => entry.page === 'sprints' && entry.label === 'Finished last sprint');
  assert.equal(entry?.unit, 'text');
  assert.ok(entry?.sql);
  const open = { starts: '2027-01-04T02:00:00Z', closed_at: null, counts: { finished: 0, planned: 9, added: 0 } };
  const ended = { ...open, starts: '2026-12-31T02:00:00Z', closed_at: '2027-01-03T20:00:00Z' };
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE sprints(j); CREATE TABLE week(j);');
    const insert = db.prepare('INSERT INTO sprints VALUES (?)');
    const issue = db.prepare('INSERT INTO week VALUES (?)');
    const added = { starts: ended.starts, added: true, state: 'finished' };
    const done = { ...added, added: false };
    for (const [rows, issues, expected] of [
      [[open], [], 'none ended yet'],
      [[open, ended], [], 'not known'],
      [[ended], [added], '–'],
      [[open, ended], [added, done, { ...done, state: 'not planned' }, { ...done, starts: open.starts }], '50%'],
    ] as const) {
      db.exec('DELETE FROM sprints; DELETE FROM week');
      for (const row of issues) issue.run(JSON.stringify(row));
      for (const row of rows) insert.run(JSON.stringify(row));
      assert.deepEqual(
        db
          .prepare(entry.sql)
          .all()
          .map((result) => Object.values(result)),
        [[expected]],
      );
    }
  } finally {
    db.close();
  }
});

test('a scripted figure whose SQL does not run against its sources fails, so the daily check never meets a broken query', () => {
  const wrong = entries().flatMap((entry) => {
    if (entry.check !== 'script' || !entry.sql) return [];
    const db = new DatabaseSync(':memory:');
    for (const source of Object.keys(entry.sources ?? {}))
      db.exec(`CREATE TABLE ${source}(j); CREATE TABLE ${source}_doc(j);`);
    try {
      db.prepare(entry.sql).all();
      return [];
    } catch (error) {
      return [`${entry.page}: ${entry.label ?? entry.label_prefix ?? entry.label_suffix}: ${(error as Error).message}`];
    } finally {
      db.close();
    }
  });
  assert.deepEqual(wrong, []);
});

test('the memory check says "at least" when a running service has no counter, as the page does', () => {
  const entry = entries().find((entry) => entry.page === 'resources' && entry.label === 'Memory held by services');
  assert.ok(entry?.sql);
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE units(j);');
    const insert = db.prepare('INSERT INTO units VALUES (?)');
    const service = { kind: 'service', active_state: 'active' };
    insert.run(JSON.stringify({ ...service, memory_current_bytes: 300 * 1_048_576 }));
    insert.run(JSON.stringify({ ...service, memory_current_bytes: null }));
    assert.deepEqual(
      db
        .prepare(entry.sql)
        .all()
        .map((row) => Object.values(row)),
      [['at least 300 MiB']],
    );
    // No running service has a counter: no row value, as the page shows none.
    db.exec('DELETE FROM units');
    insert.run(JSON.stringify(service));
    assert.deepEqual(
      db
        .prepare(entry.sql)
        .all()
        .map((row) => Object.values(row)),
      [[null]],
    );
  } finally {
    db.close();
  }
});
