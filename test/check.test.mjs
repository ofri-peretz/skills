import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashes } from '../scripts/eval.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const run = (script, ...args) => spawnSync(process.execPath, [join(repo, 'scripts', script), ...args], { encoding: 'utf8' });
const fixture = (name) => join(repo, 'fixtures', name);

test('a valid skill passes', () => {
  const r = run('check-skills.mjs', fixture('valid'));
  assert.equal(r.status, 0, r.stderr);
});

// Each broken fixture fails for its own reason and no other.
const gates = {
  yaml: /frontmatter: quote the value of "description"/,
  name: /name "other" does not match the folder/,
  description: /description is 260 characters/,
  emphasis: /"MUST" in capitals/,
  mandate: /mandate line/,
  version: /not a semver version/,
  changelog: /CHANGELOG.md starts at 0.9.0, not 1.0.0/,
  eval: /its eval result is for other SKILL.md text/,
};
for (const [gate, reason] of Object.entries(gates)) {
  test(`the ${gate} gate rejects its fixture`, () => {
    const r = run('check-skills.mjs', fixture(gate));
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  });
}

test('a repo with no skills fails', () => {
  assert.equal(run('check-skills.mjs', fixture('plugin-version')).status, 1);
});

test('plugin versions that differ from package.json fail', () => {
  const r = run('plugin-version.mjs', '--check', fixture('plugin-version'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /package.json is 0.2.0, plugin.json 0.1.0/);
  assert.match(r.stderr, /root package.json is 0.1.0, demo 0.2.0/);
});

test('a changed skill needs a higher version and a new score, not lower than before', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-bump-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { env, stdio: 'ignore' });
  const check = () =>
    spawnSync(process.execPath, [join(repo, 'scripts/check-skills.mjs'), dir, '--base', 'HEAD'], { encoding: 'utf8', env });
  try {
    cpSync(fixture('valid'), dir, { recursive: true });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'base');
    assert.equal(check().status, 0, 'unchanged');

    const skill = join(dir, 'plugins/demo/skills/sample/SKILL.md');
    const log = join(dir, 'plugins/demo/skills/sample/CHANGELOG.md');
    writeFileSync(skill, `${readFileSync(skill, 'utf8')}\nOne more line.\n`);
    const r = check();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /its version is still 1.0.0/);

    writeFileSync(skill, readFileSync(skill, 'utf8').replace('1.0.0', '1.0.1'));
    writeFileSync(log, readFileSync(log, 'utf8').replace('## 1.0.0', '## 1.0.1\n\nOne more line.\n\n## 1.0.0'));
    assert.match(check().stderr, /its eval result is for other SKILL.md text/);

    const result = join(dir, 'plugins/demo/evals/sample.result.json');
    const score = (passRate) =>
      writeFileSync(result, JSON.stringify({ hash: hashes(join(dir, 'plugins/demo/skills/sample')), passRate }));
    score(0.9);
    assert.match(check().stderr, /eval pass rate fell from 1 to 0.9/);
    score(1);
    assert.equal(check().status, 0, 'bumped and scored');

    rmSync(result);
    assert.match(check().stderr, /no eval result/);
    rmSync(join(dir, 'plugins/demo/evals'), { recursive: true });
    assert.match(check().stderr, /no eval cases/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
