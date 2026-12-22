// Scores a skill on its cases in plugins/<plugin>/evals/<skill>/ and stores the result (spec R4).
// `npm run eval -- <skill>` runs Claude on your own login, so CI never does: it only checks the
// stored file (R5, checkEval below).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hashDir } from './vendor.mjs';

const MODEL = 'claude-sonnet-5-6';
const RUNS = 3;
const round = (n) => Math.round(n * 1000) / 1000;
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const paths = (dir) => {
  const evals = join(dirname(dirname(dir)), 'evals');
  return { cases: join(evals, basename(dir)), result: join(evals, `${basename(dir)}.result.json`) };
};
export const hashes = (dir) => ({ skill: sha(join(dir, 'SKILL.md')), cases: hashDir(paths(dir).cases) });

export function median(values) {
  const v = values.toSorted((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Tokens of one run: everything read, cached or not, plus everything written. */
export function traceTokens(trace) {
  const last = trace.trim().split('\n').map((l) => JSON.parse(l)).findLast((e) => e.type === 'result');
  if (!last?.usage) throw new Error('the trace has no usage');
  const u = last.usage;
  return u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens + u.output_tokens;
}

/** The stored result, from `claude plugin eval --json` output. A run that broke has no score; one that
 *  used up its turns does, because the graders still read what it did. */
export function summarize(out, readTrace) {
  const runs = { with: [], without: [] };
  const cases = {};
  for (const c of out.cases) {
    for (const arm of ['with', 'without']) {
      for (const r of c.arms[arm]) {
        if (r.error && !/maximum number of turns/.test(r.error)) throw new Error(`${c.name} (${arm} the skill): ${r.error}`);
        runs[arm].push(r);
      }
    }
    cases[c.name] = { passRate: round(c.aggregates.passRate), passRateWithout: round(c.aggregates.passRateWithout) };
  }
  if (out.partial || !runs.with.length || runs.with.length !== runs.without.length) throw new Error('the eval did not finish');
  const rate = (arm) => round(runs[arm].filter((r) => r.passed).length / runs[arm].length);
  return {
    passRate: rate('with'),
    passRateWithout: rate('without'),
    medianTokens: median(runs.with.map((r) => traceTokens(readTrace(r.tracePath)))),
    runsPerCase: out.cases[0].runsPerCase,
    cases,
  };
}

/** The ratchet: the result must score this SKILL.md on these cases, and not lower than `base` did. */
export function checkEval(root, dir, base) {
  const { cases, result } = paths(dir);
  const redo = `run \`npm run eval -- ${basename(dir)}\``;
  if (!existsSync(cases)) return [`no eval cases in ${relative(root, cases)}`];
  if (!existsSync(result)) return [`no eval result; ${redo}`];
  const now = JSON.parse(readFileSync(result, 'utf8'));
  const hash = hashes(dir);
  for (const part of ['skill', 'cases'])
    if (now.hash?.[part] !== hash[part]) return [`its eval result is for other ${part === 'skill' ? 'SKILL.md text' : 'cases'}; ${redo}`];
  if (typeof now.passRate !== 'number') return [`its eval result has no pass rate; ${redo}`];
  if (!base) return [];
  const was = previous(root, result, base);
  return was && now.passRate < was.passRate ? [`eval pass rate fell from ${was.passRate} to ${now.passRate}`] : [];
}

function previous(root, file, base) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const path = relative(root, file).replaceAll('\\', '/');
  return git('ls-tree', base, '--', path) ? JSON.parse(git('show', `${base}:${path}`)) : null;
}

function run(dir) {
  const plugin = dirname(dirname(dir));
  const name = basename(dir);
  const { result } = paths(dir);
  const tmp = mkdtempSync(join(tmpdir(), 'skill-eval-'));
  const json = join(tmp, 'out.json');
  let out;
  try {
    // Exit 1 only means a case scored below the threshold, so the JSON decides, not the exit code.
    spawnSync(
      'claude',
      ['plugin', 'eval', plugin, '--case', `${name}.*`, '--runs', RUNS, '-j', 4, '--model', MODEL, '--ablation', 'with-without',
        '--allow-tools', 'Write', '--trust-plugin', '--no-publish', '--keep-temp', '--output-dir', tmp, '--json', json].map(String),
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    if (!existsSync(json)) throw new Error('claude plugin eval wrote no result');
    out = JSON.parse(readFileSync(json, 'utf8'));
    const summary = summarize(out, (p) => readFileSync(p, 'utf8'));
    writeFileSync(result, `${JSON.stringify({ skill: name, model: MODEL, hash: hashes(dir), ...summary }, null, 2)}\n`);
    return summary;
  } finally {
    // --keep-temp leaves each run's folder behind, sealed; the trace in it is read by now.
    for (const c of out?.cases ?? []) for (const r of [...c.arms.with, ...c.arms.without]) if (r.tracePath) unseal(dirname(dirname(r.tracePath)));
    rmSync(tmp, { recursive: true, force: true });
  }
}

function unseal(dir) {
  if (!/^e-\w+$/.test(basename(dir)) || !existsSync(dir)) return;
  for (const d of [dir, join(dir, 'sealed')]) if (existsSync(d)) chmodSync(d, 0o700);
  spawnSync('chmod', ['-R', 'u+rwX', dir]);
  rmSync(dir, { recursive: true, force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const names = process.argv.slice(2);
  if (!names.length) throw new Error('usage: npm run eval -- <skill>...');
  for (const name of names) {
    const dir = readdirSync('plugins').map((p) => resolve('plugins', p, 'skills', name)).find((d) => existsSync(paths(d).cases));
    if (!dir) throw new Error(`no eval cases for "${name}"`);
    const s = run(dir);
    console.log(`${name}: ${s.passRate} with, ${s.passRateWithout} without, ${s.medianTokens} tokens`);
    for (const [c, r] of Object.entries(s.cases)) console.log(`  ${c}: ${r.passRate} with, ${r.passRateWithout} without`);
  }
}
