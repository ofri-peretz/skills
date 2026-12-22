import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { BRANCH, inScope, problems, readContext, syncRepo, textHash } from '../scripts/sync.mjs';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...id, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const put = (base, path, text) => {
  mkdirSync(dirname(join(base, path)), { recursive: true });
  writeFileSync(join(base, path), text);
};
const skill = (name, text) => `---\nname: ${name}\ndescription: Does ${name}.\n---\n\n${text}\n`;

/** A repo on "GitHub" with its own skill, an old hookset copy and an old pin, and a release to sync. */
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skills-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [url, work, release] = ['repo.git', 'work', 'release'].map((n) => join(dir, n));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', url], { env });
  execFileSync('git', ['init', '-q', '-b', 'main', work], { env });
  git(work, 'remote', 'add', 'origin', url);
  put(work, 'CLAUDE.md', 'ours\n');
  put(work, '.claude/skills/mine/SKILL.md', skill('mine', 'Our own.'));
  put(work, '.claude/skills/old/SKILL.md', skill('old', '<!-- Vendored from somewhere -->\n\nSay "hi".'));
  put(work, 'lefthook.yml', 'remotes:\n  - ref: hookset@1.8.0\n');
  put(work, '.github/workflows/hooks.yml', 'uses: x/y/.github/workflows/hookset-check.yml@hookset@1.8.0\n');
  const push = (message) => (git(work, 'add', '-A'), git(work, 'commit', '-qm', message), git(work, 'push', '-q', 'origin', 'HEAD:main'));
  push('first');
  put(release, 'plugins/a/skills/one/SKILL.md', skill('one', 'Release one.'));
  put(release, 'plugins/b/skills/old/SKILL.md', skill('old', 'Say "hello".'));
  put(release, 'NOTICE', 'licenses\n');
  put(release, 'lefthook.yml', 'remotes:\n  - ref: hookset@1.15.1\n');
  const shipped = { old: [textHash(join(work, '.claude/skills/old'))] };
  // Stands in for hookset: ten tokens per skill, and the ceiling the repo has on disk.
  const context = (repo) => {
    const config = join(repo, '.claude/hookset.json');
    return { tokens: 10 * readdirSync(join(repo, '.claude/skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).length, ceiling: existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')).context?.tokens : undefined };
  };
  const run = (tag = 'v1', init = () => {}) => {
    const { added, ...result } = syncRepo({ url, base: 'main', release, tag, shipped, hookset: { init, context }, git: id });
    return result;
  };
  const at = (path, ref = BRANCH) => git(url, 'show', `${ref}:${path}`);
  const merge = () => {
    git(work, 'fetch', '-q', 'origin');
    git(work, 'merge', '-q', '--squash', `origin/${BRANCH}`);
    git(work, 'commit', '-qm', 'sync');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
  };
  return { url, work, release, run, at, merge, push };
}

test('a repo that is behind gets the skills, the pins and a lock, and nothing else changes', (t) => {
  const { run, at } = setup(t);
  const result = run();
  assert.deepEqual(result, { pushed: true, differs: true, kept: [] });
  assert.match(at('.claude/skills/one/SKILL.md'), /Release one/);
  assert.match(at('.claude/skills/old/SKILL.md'), /hello/, 'an old hookset copy is replaced');
  assert.match(at('.claude/skills/NOTICE'), /licenses/);
  assert.match(at('lefthook.yml'), /hookset@1\.15\.1/);
  assert.match(at('.github/workflows/hooks.yml'), /hookset-check\.yml@hookset@1\.15\.1/);
  const lock = JSON.parse(at('.claude/skills.lock'));
  assert.equal(lock.release, 'v1');
  assert.deepEqual(Object.keys(lock.skills), ['old', 'one']);
  assert.equal(at('CLAUDE.md'), 'ours');
  assert.match(at('.claude/skills/mine/SKILL.md'), /Our own/);
  assert.match(at('CLAUDE.md', 'main'), /ours/, 'main is never pushed to');
});

test('a second run makes no diff, before and after the merge', (t) => {
  const { url, run, merge } = setup(t);
  run();
  const head = git(url, 'rev-parse', BRANCH);
  assert.deepEqual(run(), { pushed: false, differs: true, kept: [] });
  assert.equal(git(url, 'rev-parse', BRANCH), head);
  merge();
  git(url, 'branch', '-D', BRANCH);
  assert.deepEqual(run(), { pushed: false, differs: false, kept: [] });
  assert.throws(() => git(url, 'rev-parse', '--verify', BRANCH), 'no diff leaves no branch');
});

test('an edited synced skill is kept and named, a reformatted one is not an edit', (t) => {
  const { work, release, run, at, merge, push } = setup(t);
  run();
  merge();
  appendFileSync(join(work, '.claude/skills/one/SKILL.md'), 'Our extra rule.\n');
  put(work, '.claude/skills/old/SKILL.md', skill('old', "Say  'hello'.\n"));
  push('edit');
  put(release, 'plugins/a/skills/one/SKILL.md', skill('one', 'Release two.'));
  put(release, 'plugins/b/skills/old/SKILL.md', skill('old', 'Say "bye".'));
  assert.deepEqual(run('v2').kept, ['one']);
  assert.match(at('.claude/skills/one/SKILL.md'), /Release one[\s\S]*Our extra rule/);
  assert.match(at('.claude/skills/old/SKILL.md'), /bye/);
  merge();
  assert.deepEqual(run('v3').kept, ['one'], 'it stays an edit on the next release');
});

test('a skill of the same name the repo wrote itself is kept', (t) => {
  const { work, run, at, push } = setup(t);
  put(work, '.claude/skills/one/SKILL.md', skill('one', 'Written here.'));
  push('own');
  assert.deepEqual(run().kept, ['one']);
  assert.match(at('.claude/skills/one/SKILL.md'), /Written here/);
  assert.equal(JSON.parse(at('.claude/skills.lock')).skills.one, undefined);
});

test('a skill dropped from the release goes, unless it was edited', (t) => {
  const { work, release, run, at, merge, push } = setup(t);
  run();
  merge();
  appendFileSync(join(work, '.claude/skills/one/SKILL.md'), 'Our extra rule.\n');
  push('edit');
  for (const s of ['a/skills/one', 'b/skills/old']) rmSync(join(release, 'plugins', s), { recursive: true });
  put(release, 'plugins/a/skills/new/SKILL.md', skill('new', 'New.'));
  assert.deepEqual(run('v2').kept, ['one']);
  assert.match(at('.claude/skills/one/SKILL.md'), /Our extra rule/);
  assert.throws(() => at('.claude/skills/old/SKILL.md'));
});

test('the context ceiling goes up by what the sync adds, and hides no earlier overrun', (t) => {
  const { url, work, run, at, merge, push } = setup(t);
  const ceiling = () => JSON.parse(at('.claude/hookset.json')).context.tokens;
  put(work, '.claude/hookset.json', '{ "ask": [], "context": { "tokens": 15 } }\n');
  push('a ceiling the two skills are already over');
  run();
  assert.equal(ceiling(), 25, '15 plus the one new skill, under the 30 it now measures');
  put(work, '.claude/hookset.json', '{ "ask": ["x"], "context": { "tokens": 20 } }\n');
  push('main moved the ceiling');
  run('v2');
  assert.equal(ceiling(), 30);
  assert.deepEqual(JSON.parse(at('.claude/hookset.json')).ask, ['x']);
  merge();
  git(url, 'branch', '-D', BRANCH);
  assert.equal(run('v2').differs, false);
});

test('hookset context output is read as hookset 1.15 prints it, and anything else stops the sync', () => {
  assert.deepEqual(readContext('{"ok":false,"data":{"tokens":815,"entries":[],"ceiling":324}}'), { tokens: 815, ceiling: 324 });
  assert.deepEqual(readContext('{"ok":false,"data":{"tokens":815}}'), { tokens: 815, ceiling: undefined });
  for (const out of ['', undefined, '{"tokens":815}']) assert.throws(() => readContext(out), /no token count/);
});

test('an open sync branch takes in main and keeps its history', (t) => {
  const { url, work, run, at, push } = setup(t);
  run();
  const first = git(url, 'rev-parse', BRANCH);
  put(work, 'lefthook.yml', 'remotes:\n  - ref: hookset@1.9.0\n');
  put(work, 'new.txt', 'from main\n');
  push('main moved');
  assert.equal(run('v2').pushed, true);
  git(url, 'merge-base', '--is-ancestor', first, BRANCH);
  assert.match(at('new.txt'), /from main/);
  assert.match(at('lefthook.yml'), /hookset@1\.15\.1/, 'the conflict is settled');
});

test('what hookset init writes is part of the sync, and its failure pushes nothing', (t) => {
  const { url, run, at } = setup(t);
  assert.throws(() => run('v1', () => { throw new Error('init failed'); }), /init failed/);
  assert.throws(() => git(url, 'rev-parse', '--verify', BRANCH));
  run('v1', (dir, version) => put(dir, '.claude/hooks/x.mjs', `// ${version}\n`));
  assert.match(at('.claude/hooks/x.mjs'), /1\.15\.1/);
});

test('--check names a repo that is behind, and a sync PR that is red, in conflict or old', () => {
  const now = Date.parse('2026-01-10T00:00:00Z');
  const pr = (over = {}) => ({ url: 'u', createdAt: '2026-01-09T12:00:00Z', mergeable: 'MERGEABLE', statusCheckRollup: [{ conclusion: 'SUCCESS' }], ...over });
  assert.deepEqual(problems({ lock: { release: 'v1' } }, 'v1', now), []);
  assert.match(problems({ lock: null }, 'v1', now)[0], /never synced/);
  assert.match(problems({ lock: { release: 'v0' } }, 'v1', now)[0], /behind.*v0/);
  const with_ = (over) => problems({ lock: { release: 'v1' }, pr: pr(over) }, 'v1', now).join();
  assert.equal(with_({}), '');
  assert.match(with_({ statusCheckRollup: [{ conclusion: 'FAILURE' }] }), /red/);
  assert.match(with_({ statusCheckRollup: [{ state: 'ERROR' }] }), /red/);
  assert.match(with_({ mergeable: 'CONFLICTING' }), /conflict/);
  assert.match(with_({ createdAt: '2026-01-08T00:00:00Z' }), /more than a day/);
});

test('the profile repos, this repo, empty repos and opted-out repos are out of scope', () => {
  const repo = (nameWithOwner, over = {}) => ({ nameWithOwner, defaultBranchRef: { name: 'main' }, repositoryTopics: null, ...over });
  assert.equal(inScope(repo('o/app')), true);
  for (const r of [repo('o/o'), repo('o/.github'), repo('ofri-peretz/skills'), repo('o/new', { defaultBranchRef: { name: '' } }), repo('o/x', { repositoryTopics: [{ name: 'no-skills-sync' }] })])
    assert.equal(inScope(r), false, r.nameWithOwner);
});
