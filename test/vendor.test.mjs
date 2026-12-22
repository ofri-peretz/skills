import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashes } from '../scripts/eval.mjs';

const scripts = fileURLToPath(new URL('../scripts', import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const node = (script, ...args) => spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: 'utf8', env });

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skills-vendor-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const up = join(dir, 'upstream');
  const root = join(dir, 'ours');
  const put = (base, path, text) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  };
  const git = (...args) =>
    execFileSync('git', ['-C', up, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const manifest = (...skills) => put(up, '.claude-plugin/plugin.json', JSON.stringify({ skills }));
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'x');
    return git('rev-parse', 'HEAD');
  };
  mkdirSync(up);
  git('init', '-q');
  put(up, 'LICENSE', 'MIT License\n\nCopyright (c) Up Stream\n');
  // Shouts, says "always use" and has no version: none of our wording rules apply to a vendored skill.
  put(up, 'skills/a/one/SKILL.md', '---\nname: one\ndescription: First.\n---\n\nYou MUST always use this.\n');
  put(up, 'skills/a/one/extra.md', 'more\n');
  put(up, 'skills/b/two/SKILL.md', '---\nname: two\ndescription: Second.\n---\n\nTwo.\n');
  manifest('./skills/a/one', './skills/b/two');
  put(root, 'vendor.json', JSON.stringify({ up: { plugin: 'craft', repo: up, commit: null, skills: {} } }));
  const vendor = (sha) => node('vendor.mjs', 'up', sha, root);
  const check = () => node('check-skills.mjs', root);
  return { up, root, put, git, manifest, commit, vendor, check };
}
const ok = (r) => assert.equal(r.status, 0, r.stderr);
const skill = (root, name) => join(root, 'plugins/craft/skills', name);

test('vendoring copies every listed skill byte for byte, with its license and commit', (t) => {
  const { up, root, commit, vendor, check } = setup(t);
  const sha = commit();
  ok(vendor(sha));
  for (const f of ['one/SKILL.md', 'one/extra.md']) assert.deepEqual(readFileSync(skill(root, f)), readFileSync(join(up, 'skills/a', f)));
  assert.equal(JSON.parse(readFileSync(join(root, 'vendor.json'), 'utf8')).up.commit, sha);
  assert.match(readFileSync(join(root, 'NOTICE'), 'utf8'), new RegExp(`${sha}[\\s\\S]*Copyright \\(c\\) Up Stream`));
  ok(check());
});

test('an edited, extended or missing vendored skill fails', (t) => {
  const { root, put, commit, vendor, check } = setup(t);
  const sha = commit();
  const breaks = [
    [() => put(skill(root, 'two'), 'SKILL.md', '---\nname: two\ndescription: Mine.\n---\n'), /two: differs from up@/],
    [() => put(skill(root, 'two'), 'new.md', 'x'), /two: differs from up@/],
    [() => rmSync(skill(root, 'two'), { recursive: true }), /two: missing/],
  ];
  for (const [edit, reason] of breaks) {
    ok(vendor(sha));
    ok(check());
    edit();
    const r = check();
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
  }
});

test('an update takes new text and removes a skill upstream dropped, and leaves ours alone', (t) => {
  const { up, root, put, manifest, commit, vendor, check } = setup(t);
  ok(vendor(commit()));
  put(skill(root, 'ours'), 'SKILL.md', '---\nname: ours\ndescription: Ours.\nmetadata:\n  version: "1.0.0"\n---\n');
  put(skill(root, 'ours'), 'CHANGELOG.md', '## 1.0.0\n');
  const evals = join(dirname(dirname(skill(root, 'ours'))), 'evals');
  put(evals, 'ours/loads/prompt.md', 'Go.\n');
  put(evals, 'ours.result.json', JSON.stringify({ hash: hashes(skill(root, 'ours')), passRate: 1 }));
  put(up, 'skills/a/one/SKILL.md', '---\nname: one\ndescription: First, again.\n---\n');
  manifest('./skills/a/one');
  ok(vendor(commit()));
  assert.match(readFileSync(join(skill(root, 'one'), 'SKILL.md'), 'utf8'), /again/);
  assert.equal(existsSync(skill(root, 'two')), false);
  assert.equal(existsSync(skill(root, 'ours')), true);
  ok(check());
});

test('it refuses a path outside upstream, a symlink, and a name we already use, and changes nothing', (t) => {
  const { up, root, put, manifest, commit, vendor } = setup(t);
  const before = readFileSync(join(root, 'vendor.json'), 'utf8');
  const refuse = (reason) => {
    const r = vendor(commit());
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
    assert.equal(readFileSync(join(root, 'vendor.json'), 'utf8'), before);
  };
  manifest('./skills/../../ours');
  refuse(/outside/);
  symlinkSync('/etc/hosts', join(up, 'skills/a/one/link'));
  manifest('./skills/a/one');
  refuse(/symlink/);
  rmSync(join(up, 'skills/a/one/link'));
  put(root, 'plugins/ai-sdlc/skills/one/SKILL.md', 'ours');
  refuse(/already/);
});
