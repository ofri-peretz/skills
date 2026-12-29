import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeStats, percentile, reviewStats } from '../plugins/ai-sdlc/skills/practice-reconciler/scripts/pace.mjs';

const SCRIPT = fileURLToPath(new URL('../plugins/ai-sdlc/skills/practice-reconciler/scripts/pace.mjs', import.meta.url));

test('percentile is nearest-rank, and null for no values', () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([9], 0.9), 9);
  assert.equal(percentile([10, 1, 2, 3], 0.5), 2);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 0.9), 9);
});

test('merge time leaves out release PRs', () => {
  const pr = (title, min) => ({ title, createdAt: '2026-01-01T00:00:00Z', mergedAt: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() });
  assert.deepEqual(mergeStats([pr('fix(a): b', 10), pr('chore(release): v1', 900), pr('feat(a): c', 30)]), { prs: 2, p50: 10, p90: 30 });
});

test('merge time leaves out PRs a workflow opens from its own fixed branch', () => {
  const pr = (headRefName, min) => ({ title: 'chore(docs): sync', headRefName, createdAt: '2026-01-01T00:00:00Z', mergedAt: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() });
  const generated = ['chore/skills-sync', 'automated/docs-data-sync', 'changeset-release/main'].map((b) => pr(b, 3));
  assert.deepEqual(mergeStats([pr('fix/b', 100), pr('feat/automated/x', 100), ...generated]), { prs: 2, p50: 100, p90: 100 });
});

test('a skipped or cancelled review has no duration', () => {
  const run = (conclusion, s) => ({ conclusion, run_started_at: '2026-01-01T00:00:00Z', updated_at: new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString() });
  assert.deepEqual(reviewStats([run('success', 200), run('skipped', 1), run('cancelled', 5), run('failure', 400), run(null, 3)]), {
    runs: 2, p50: 200, p90: 400, failed: 1, cancelled: 1,
  });
});

test('a repo that cannot be read is an error, and the others are still measured', () => {
  const bin = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  try {
    // As the real one does: `api` fails for a missing repo, while `pr list --search` finds nothing.
    writeFileSync(
      join(bin, 'gh'),
      `#!${process.execPath}
const a = process.argv.slice(2).join(' ');
const out = (v) => console.log(JSON.stringify(v));
if (a.startsWith('api') && a.includes('o/gone')) { console.error('HTTP 404'); process.exitCode = 1; }
else if (a.includes('/runs')) out({ workflow_runs: [{ conclusion: 'success', run_started_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:02:00Z' }] });
else if (a.startsWith('api')) out({ workflows: [{ id: 1, name: 'Claude Code Review', path: 'x.yml', state: 'active' }] });
else out(a.includes('o/gone') ? [] : [{ title: 'fix: a', createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-01T00:07:00Z' }]);
`,
      { mode: 0o755 },
    );
    const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
    const r = spawnSync(process.execPath, [SCRIPT, 'o/gone', 'o/fine'], { encoding: 'utf8', env });
    assert.match(r.stdout, /^o\/fine\t1\t7\t7\t1\t120\t120\t0\t0$/m);
    assert.match(r.stdout, /^o\/gone\tERROR /m);
    assert.equal(r.status, 1);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
