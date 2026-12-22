import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articles, changes, link, pageText, plan, SOURCES, treeItems } from '../scripts/watch.mjs';

test('a listing page gives its own articles only', () => {
  const html = '<a href="/blog/one/">1</a><a href="https://x.dev/blog/two?utm=1">2</a><a href="/blog">all</a><a href="/about">no</a><a href="https://other.dev/blog/three">no</a><a href="/blog/tag/four">no</a>';
  assert.deepEqual(articles(html, 'https://x.dev/blog'), { one: 'published', two: 'published' });
  assert.deepEqual(articles('<a href="/research/five">5</a><a href="/engineering/six">6</a>', 'https://x.dev/engineering', 'https://x.dev/research'), { five: 'published' });
});

test('a script or menu change is not a page change, a text change is', () => {
  const page = (text, script) => `<nav>${script}</nav><main><h1>Playbook</h1><script>${script}</script><p>${text}</p></main>`;
  assert.equal(pageText(page('six stages', 'a')), pageText(page('six stages', 'b')));
  assert.notEqual(pageText(page('six stages', 'a')), pageText(page('seven stages', 'a')));
  assert.throws(() => pageText('<body>moved</body>'), /no <main>/);
});

test('a repo gives skill folders or files, and a cut list is an error', () => {
  const tree = [
    { path: 'skills/tdd', type: 'tree', sha: 'a' },
    { path: 'skills/tdd/SKILL.md', type: 'blob', sha: 'b' },
    { path: 'skills', type: 'tree', sha: 'c' },
    { path: 'templates/spec.md', type: 'blob', sha: 'd' },
  ];
  assert.deepEqual(treeItems({ tree }, { skills: 'skills/' }), { 'skills/tdd': 'a' });
  assert.deepEqual(treeItems({ tree }, { files: 'templates/' }), { 'templates/spec.md': 'd' });
  assert.throws(() => treeItems({ tree, truncated: true }, { skills: 'skills/' }), /cut/);
});

test('new, changed and removed are filed; an article that left its listing is not', () => {
  const [before, now] = [{ a: '1', b: '1', c: '1' }, { a: '1', b: '2', d: '1' }];
  assert.deepEqual(changes(before, now, { repo: 'x/y' }).map((c) => `${c.kind} ${c.id}`), ['changed b', 'new d', 'removed c']);
  assert.deepEqual(changes(before, now, { list: 'https://x.dev' }).map((c) => c.id), ['b', 'd']);
  assert.deepEqual(changes(now, now, { repo: 'x/y' }), []);
});

test('a version is filed once, and an open issue follows the newest version', () => {
  const source = SOURCES.superpowers;
  const change = (hash) => [{ id: 'skills/tdd', hash, kind: 'changed' }];
  const [first] = plan('superpowers', source, change('v2'), []);
  assert.equal(first.number, undefined);
  assert.equal(first.title, 'watch(superpowers): skills/tdd changed');
  assert.ok(first.body.includes(link(source, 'skills/tdd')));

  for (const state of ['OPEN', 'CLOSED']) assert.deepEqual(plan('superpowers', source, change('v2'), [{ number: 7, state, body: first.body }]), []);
  assert.equal(plan('superpowers', source, change('v3'), [{ number: 7, state: 'OPEN', body: first.body }])[0].number, 7);
  assert.equal(plan('superpowers', source, change('v3'), [{ number: 7, state: 'CLOSED', body: first.body }])[0].number, undefined);
});
