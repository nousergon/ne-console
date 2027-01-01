import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { CHOICES, DECISIONS, page, read, WAITING } from '../src/backoffice.ts';
import { serve } from '../src/main.ts';
import type { S3 } from '../src/s3.ts';
import { text } from '../src/text.ts';

const now = new Date('2026-01-01T12:00:00Z');
function store(body: unknown): S3 {
  return {
    list: async () => [],
    async get(key) {
      assert.equal(key, WAITING);
      if (body === undefined) throw new Error('S3 answered 404');
      return JSON.stringify(body);
    },
  };
}
const render = async (queue: unknown[], generatedAt = now.toISOString()): Promise<string> =>
  page(await read(store({ generated_at: generatedAt, queue })), now);

test('unknown review kinds are not dropped and keep all their raw fields', async () => {
  const other = { review: 'close', proposal_id: 'month-end', supersedes: ['old'], extra: { pending: true } };
  const out = text(await render([other]));
  assert.ok(out.includes(`## Other items waiting\n${JSON.stringify(other)}`));
});

test('a script in a waiting field is escaped without losing its text', async () => {
  const script = '<script>alert(1)</script>';
  const out = await render([{ review: 'break', headline: 'Cash does not match', our_books: { note: script } }]);
  assert.ok(!out.includes(script));
  assert.match(out, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.ok(text(out).includes(`Our books: ${JSON.stringify({ note: script })}`));
});

test('a missing or malformed record does not look like an empty queue', async () => {
  for (const body of [
    undefined,
    { generated_at: now.toISOString() },
    { queue: [] },
    { generated_at: now.toISOString(), queue: [null] },
  ]) {
    const out = page(await read(store(body)), now);
    assert.match(out, /What waits is not known/);
    assert.doesNotMatch(out, /No items are waiting/);
    assert.doesNotMatch(out, /S3 answered/);
  }
  assert.match(await render([]), /No items are waiting/);
});

test('an old queue stays visible with an out-of-date warning instead of looking current', async () => {
  const out = await render([{ review: 'audit', headline: 'Still visible' }], '2025-12-30T11:59:59Z');
  assert.match(out, /Out of date: .*more than 2 days ago/);
  assert.match(out, /Still visible/);
  assert.doesNotMatch(await render([], '2025-12-30T11:59:59Z'), /No items are waiting/);
  assert.doesNotMatch(await render([], '2025-12-30T12:00:00Z'), /Out of date/);
});

test('breaks and audits stay in separate oldest-first lists with their own journal labels', async () => {
  const out = text(
    await render([
      { review: 'audit', headline: 'Newer audit', age_trading_days: 1 },
      { review: 'break', headline: 'Newer break', age_trading_days: 0 },
      { review: 'audit', headline: 'Older audit', age_trading_days: 3, approval_journal: ['confirm'] },
      { review: 'break', headline: 'Older break', age_trading_days: 2, tier3: { approval_journal: ['post'] } },
    ]),
  );
  assert.deepEqual(
    out.split('\n').filter((line) => line.startsWith('#')),
    [
      '## Decide these: each difference between our books and IB',
      '### Older break',
      '### Newer break',
      '## Check these: changes an approved rule made on its own',
      '### Older audit',
      '### Newer audit',
      '## Decided, newest first',
    ],
  );
  assert.match(out, /Approval would post: \["post"\]/);
  assert.match(out, /Confirming would post: \["confirm"\]/);
});

function decisions(files: string[], get: S3['get']): S3 {
  const waiting = store({ generated_at: now.toISOString(), queue: [] });
  return {
    async list(prefix) {
      assert.equal(prefix, DECISIONS);
      return files.map((file) => ({ key: prefix + file, modified: now }));
    },
    get: (key) => (key === WAITING ? waiting.get(key) : get(key)),
  };
}

test('only the newest 200 decision keys are read even when the oldest is listed first', async () => {
  const recent = Array.from({ length: 200 }, (_, index) => `2026-01-01/${index}.json`);
  const reads: string[] = [];
  const s3 = decisions(['2025-12-31/old.json', ...recent, '2026-01-01/', '2026-02-30/bad.json'], async (key) => {
    reads.push(key);
    return JSON.stringify({ decided_at: now.toISOString() });
  });
  const out = text(page(await read(s3), now));
  assert.deepEqual(reads.sort(), recent.map((file) => DECISIONS + file).sort());
  assert.match(out, /200 newest of 201/);
});

test('decision rows follow the actual decision time and keep escaped fields in the text view', async () => {
  const s3 = decisions(['2026-01-01/a.json', '2026-01-01/b.json'], async (key) =>
    JSON.stringify({
      decided_at: key.endsWith('a.json') ? now.toISOString() : '2026-01-01T13:00:00+02:00',
      decided_by: 'reviewer',
      verdict: 'approve',
      class: 'break',
      trading_day: '2025-12-31',
      proposed_nature: 'fee',
      proposed_action: 'check',
      decided_nature: 'interest',
      decided_action: 'post',
      note: '<script>note</script>',
      proposal_id: 'p1',
    }),
  );
  const out = page(await read(s3), now);
  assert.doesNotMatch(out, /<script>/);
  const lines = text(out)
    .split('\n')
    .filter((line) => line.startsWith('| Thu'));
  assert.deepEqual(
    lines,
    ['Thu, Jan 1, 4:00 AM PT', 'Thu, Jan 1, 3:00 AM PT'].map(
      (at) =>
        `| ${at} | reviewer | approve | break | 2025-12-31 | fee | check | interest | post | <script>note</script> |`,
    ),
  );
});

test('eight decisions without nature or action show only populated columns and keep each id in its tooltip', async () => {
  const files = Array.from({ length: 8 }, (_, i) => `2026-01-01/${i}.json`);
  const s3 = decisions(files, async (key) => {
    const i = files.indexOf(key.slice(DECISIONS.length));
    return JSON.stringify({
      decided_at: `2026-01-01T12:0${7 - i}:00Z`,
      verdict: 'confirm',
      proposal_id: `p"${i}`,
      note: ' ',
    });
  });
  const out = page(await read(s3), now);
  assert.deepEqual(out.match(/<th>.*?<\/th>/g), ['<th>Decided at</th>', '<th>Verdict</th>']);
  for (const i of files.keys()) {
    assert.ok(out.includes(`<tr title="p&#34;${i}"><td>Thu, Jan 1, 4:0${7 - i} AM PT</td><td>confirm</td></tr>`));
  }
});

test('one decided action keeps its column with dashes elsewhere even when its time is unreadable', async () => {
  const s3 = decisions(['2026-01-01/a.json', '2026-01-01/b.json'], async (key) =>
    JSON.stringify(
      key.endsWith('a.json') ? { decided_at: 'bad', decided_action: 'post' } : { decided_at: now.toISOString() },
    ),
  );
  const found = await read(s3);
  assert.ok('problem' in found);
  const out = text(page(found, now));
  assert.match(out, /\| Decided at \| Decided action \|/);
  assert.match(out, /4:00 AM PT \| – \|/);
  assert.match(out, /not known \[AMBER, not known\] \| post \|/);
});

test('failed and malformed decision reads each leave a dated row without the error text', async () => {
  const s3 = decisions(['2026-01-01/a.json', '2025-12-31/b.json'], async (key) => {
    if (key.endsWith('a.json')) throw new Error('S3 answered 403');
    return '{';
  });
  const out = text(page(await read(s3), now));
  assert.match(out, /2026-01-01: decision could not be read/);
  assert.match(out, /2025-12-31: decision could not be read/);
  assert.doesNotMatch(out, /S3 answered/);
});

test('a failed listing leaves the waiting queue visible and cannot claim there are no decisions', async () => {
  const s3 = store({ generated_at: now.toISOString(), queue: [] });
  assert.match(page(await read(s3), now), /No decision recorded/);
  s3.list = async () => {
    throw new Error('S3 answered 403');
  };
  const found = await read(s3);
  assert.ok('problem' in found);
  const out = text(page(found, now));
  assert.match(out, /No items are waiting/);
  assert.match(out, /decided list is not known/);
  assert.doesNotMatch(out, /No decision recorded|S3 answered/);
});

// Accepted by crucible_trader/exception_decision_writer.py. Keep independent of the page.
const verdicts = { audit: ['confirm', 'reject'], break: ['agree', 'defer', 'correct'] };
const natures = ['event', 'defect', 'detector'];
const actions = [
  'await_broker_corporate_action',
  'book_corporate_action_manually',
  'accept_partial_fill',
  'investigate_cash',
  'investigate_shares',
  'investigate_position_count',
  'investigate_order',
  'rerun_after_feed',
  'refresh_anchor',
  'investigate_detector',
];
const proposal = { proposal_id: 'p"1', tenant: 'a&b', supersedes: 'previous' };
const cash = { ...proposal, review: 'break', nature: 'event', action: 'close_suspense_cash' };

test('decision forms cannot post extra fields, unsupported choices or a missing required note', async () => {
  for (const [review, allowed] of Object.entries(verdicts)) {
    const choices = CHOICES.filter((choice) => choice.review === review);
    assert.deepEqual(
      choices.map((choice) => choice.verdict),
      allowed,
    );
    const out = await render([{ ...cash, review }]);
    assert.doesNotMatch(out, /novalidate|formaction|formmethod/);
    const sent = new Set<string>();
    const corrections: string[] = [];
    for (const [form] of out.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)) {
      assert.ok(form);
      assert.match(form, /^<form method="post" action="\/back-office\/decide">/);
      assert.match(form, /name="proposal_id" value="p&#34;1"/);
      assert.match(form, /name="tenant" value="a&#38;b"/);
      const verdict = /<button type="submit" name="verdict" value="([^"]+)">/.exec(form)?.[1];
      assert.ok(verdict && allowed.includes(verdict));
      sent.add(verdict);
      const fields = ['proposal_id', 'tenant', 'verdict', 'note'];
      if (review === 'audit') {
        fields.push('supersedes');
        assert.match(form, /name="supersedes" value="previous"/);
      }
      if (verdict === 'correct') {
        fields.push('nature', 'action');
        const nature = /name="nature" value="([^"]+)"/.exec(form)?.[1];
        assert.ok(nature);
        corrections.push(nature);
        assert.match(form, /<select name="action" required>/);
        assert.deepEqual(
          [...form.matchAll(/<option value="([^"]+)">/g)].map((match) => match[1]),
          actions,
        );
      }
      assert.deepEqual([...form.matchAll(/ name="([^"]+)"/g)].map((match) => match[1]).sort(), fields.sort());
      if (verdict === 'agree' || verdict === 'confirm') assert.match(form, /<input name="note">/);
      else assert.ok(form.includes('<input name="note" required pattern=".*\\S.*">'));
    }
    assert.deepEqual([...sent], allowed);
    assert.deepEqual(corrections, review === 'break' ? natures : []);
  }
});

test('a correction cannot repeat the proposal but can change just the nature or just the action', async () => {
  const out = await render([{ ...cash, proposed_nature: 'defect', proposed_action: 'investigate_cash' }]);
  for (const nature of natures) {
    const form = out.split('</form>').find((part) => part.includes(`name="nature" value="${nature}"`));
    assert.ok(form);
    assert.equal(form.includes('value="investigate_cash"'), nature !== 'defect');
    assert.ok(form.includes('value="investigate_order"'));
  }
});

test('a missing proposal field cannot bypass the unchanged correction check', async () => {
  const out = await render([
    { ...cash, action: null },
    { ...cash, nature: '', action: 'investigate_cash' },
  ]);
  assert.doesNotMatch(out, /value="correct"/);
  assert.match(out, /Correction unavailable/);
});

test('an audit preserves every superseded identifier and refuses a partial list', async () => {
  const audit = { ...proposal, review: 'audit', supersedes: ['first', 'second'] };
  const out = await render([audit]);
  for (const [form] of out.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)) {
    assert.ok(form);
    assert.deepEqual(
      [...form.matchAll(/name="supersedes" value="([^"]+)"/g)].map((match) => match[1]),
      audit.supersedes,
    );
  }
  assert.match(out, /value="confirm"/);
  assert.doesNotMatch(await render([{ ...audit, supersedes: ['first', null] }]), /<form/);
});

test('polling keeps an open correction and its focus while refreshing the queue and removing stale forms', async () => {
  const server = serve(() => {}, '/next', {
    sources: {},
    trading: store({ generated_at: new Date().toISOString(), queue: [cash] }),
  });
  const html = await new Promise<string>((end) => {
    server.emit('request', { url: '/next/p/back-office' }, { writeHead: () => ({ end }) });
  });
  const original = /<div><h3>[^<]*<\/h3>[\s\S]*?<\/details><\/div>/.exec(html)?.[0];
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(original && script);

  // Model the DOM operations that matter: changing `open` changes serialization,
  // and disconnecting a focused element blurs it.
  const focus = {};
  const fragments = new Map<string, Child[]>();
  const document = {
    activeElement: null as object | null,
    getElementById: () => own,
    createElement: () => ({
      content: { children: [] as Child[] },
      set innerHTML(body: string) {
        const children = fragments.get(body);
        assert.ok(children);
        this.content.children = children;
      },
    }),
  };
  type Child = {
    outerHTML: string;
    contains(node: object | null): boolean;
    parentNode: object | null;
    nextElementSibling: Child | null;
    remove(): void;
  };
  const own = {
    set innerHTML(body: string) {
      this.children = [element(body)];
    },
    children: [] as Child[],
    insertBefore(child: Child, before: Child | null) {
      child.remove();
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
    },
  };
  function element(outerHTML: string, control?: object): Child {
    return {
      outerHTML,
      contains: (node: object | null) => node === control,
      get parentNode() {
        return own.children.includes(this) ? own : null;
      },
      get nextElementSibling() {
        return own.children[own.children.indexOf(this) + 1] ?? null;
      },
      remove() {
        if (!this.parentNode) return;
        own.children.splice(own.children.indexOf(this), 1);
        if (this.contains(document.activeElement)) document.activeElement = null;
      },
    };
  }
  const row = element(original, focus);
  const other = element('<div><h3>Another proposal</h3></div>');
  own.children.push(row, other);
  let poll: () => Promise<void> = async () => assert.fail('No refresh scheduled');
  let incoming = [element(other.outerHTML), element(original)];
  let ready = Promise.resolve();
  let status = 200;
  let timedOut = false;
  runInNewContext(script, {
    document,
    AbortSignal: {
      timeout: (ms: number) =>
        timedOut ? AbortSignal.abort(new DOMException('', 'TimeoutError')) : AbortSignal.timeout(ms),
    },
    setInterval: (tick: typeof poll) => {
      poll = tick;
    },
    fetch: async (_url: string, options?: RequestInit) => {
      options?.signal?.throwIfAborted();
      const body = incoming.map((child) => child.outerHTML).join('');
      fragments.set(body, incoming);
      await ready;
      return new Response(body, { status });
    },
  });
  row.outerHTML = original.replace('<details>', '<details open="">');
  document.activeElement = focus;
  await poll();
  assert.equal(own.children[0], other);
  assert.equal(own.children[1], row);
  assert.equal(document.activeElement, focus);
  assert.match(row.outerHTML, /<details open/);

  // An older poll may finish after a newer one has removed the form.
  const delayed = Promise.withResolvers<void>();
  incoming = [element(original)];
  ready = delayed.promise;
  const older = poll();
  const stale = element('<p>Out of date</p>');
  incoming = [stale];
  ready = Promise.resolve();
  await poll();
  assert.deepEqual(own.children, [stale]);
  delayed.resolve();
  await older;
  assert.deepEqual(own.children, [stale]);

  incoming = [element(original)];
  await poll();
  assert.deepEqual(own.children, incoming);
  status = 503;
  await poll();
  assert.equal(own.children.length, 1);
  assert.match(own.children[0]?.outerHTML ?? '', /Decisions are unavailable/);
  status = 200;
  await poll();
  assert.deepEqual(own.children, incoming);
  timedOut = true;
  await poll();
  assert.match(own.children[0]?.outerHTML ?? '', /Decisions are unavailable/);
});

test('an untrusted queue or a missing decision identity cannot authorize a post', async () => {
  for (const when of ['2025-12-01T12:00:00Z', '2026-01-02T12:00:00Z']) {
    assert.doesNotMatch(await render([cash], when), /<form/);
  }
  assert.doesNotMatch(
    await render([
      { ...cash, tenant: '' },
      { ...cash, review: 'audit', supersedes: null },
    ]),
    /<form/,
  );
});
