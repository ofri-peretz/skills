// How long a PR and its AI review take, per repo with merges in the window.
// `node pace.mjs [--days 7] <owner | owner/repo>...` prints a TSV. Reads GitHub through `gh`, writes nothing.
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const AT_ONCE = 3; // repos read at the same time; a rate-limit warning followed a run at 6
const REVIEWER = /claude.*review|review.*claude/i;
// Branches a workflow or a sync opens its PRs from: they merge themselves, so they say nothing about pace.
const GENERATED = /^(automated\/|changeset-release\/|dependabot\/|chore\/skills-sync$)/;

/** Nearest-rank percentile; null for no values. */
export function percentile(values, p) {
  const v = values.toSorted((a, b) => a - b);
  return v.length ? v[Math.max(0, Math.ceil(p * v.length) - 1)] : null;
}

const between = (a, b, unit) => (new Date(b) - new Date(a)) / unit;

export function mergeStats(prs) {
  const own = prs.filter((p) => !/^chore\(release\)/.test(p.title) && !GENERATED.test(p.headRefName));
  const min = own.map((p) => between(p.createdAt, p.mergedAt, 60_000));
  return { prs: own.length, p50: percentile(min, 0.5), p90: percentile(min, 0.9) };
}

/** A skipped run did no review, and a cancelled one stopped partway: neither has a duration. */
export function reviewStats(runs) {
  const count = (c) => runs.filter((r) => r.conclusion === c).length;
  const sec = runs
    .filter((r) => r.conclusion === 'success' || r.conclusion === 'failure')
    .map((r) => between(r.run_started_at, r.updated_at, 1000));
  return { runs: sec.length, p50: percentile(sec, 0.5), p90: percentile(sec, 0.9), failed: count('failure'), cancelled: count('cancelled') };
}

const run = promisify(execFile);
const gh = async (...args) => JSON.parse((await run('gh', args, { maxBuffer: 64 * 1024 * 1024 })).stdout);

async function reposOf(owner, since) {
  if (owner.includes('/')) return [owner];
  const all = await gh('repo', 'list', owner, '--no-archived', '--source', '--limit', '200', '--json', 'nameWithOwner,pushedAt');
  return all
    .filter((r) => r.pushedAt >= since)
    .map((r) => r.nameWithOwner);
}

async function measure(repo, since) {
  // First, because it fails for a repo that cannot be read; the search below just finds nothing.
  const { workflows } = await gh('api', `repos/${repo}/actions/workflows?per_page=100`);
  const merged = mergeStats(
    await gh('pr', 'list', '-R', repo, '--state', 'merged', '--search', `merged:>=${since.slice(0, 10)}`, '--limit', '200', '--json', 'title,headRefName,createdAt,mergedAt'),
  );
  if (!merged.prs) return null;
  const reviewer = workflows.find((w) => w.state === 'active' && REVIEWER.test(`${w.name} ${w.path}`));
  // ponytail: the newest 100 runs; page through them if a repo has more in a window.
  const runs = reviewer
    ? (await gh('api', `repos/${repo}/actions/workflows/${reviewer.id}/runs?per_page=100&created=>=${since.slice(0, 10)}`)).workflow_runs
    : [];
  return { merged, review: reviewer ? reviewStats(runs) : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--days');
  const days = at >= 0 ? Number(args.splice(at, 2)[1]) : 7;
  if (!args.length || !(days > 0)) throw new Error('usage: pace.mjs [--days 7] <owner | owner/repo>...');
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const n = (v) => (v === null ? '-' : Math.round(v));
  console.log('repo\tprs\tmerge_p50_min\tmerge_p90_min\treviews\treview_p50_s\treview_p90_s\treview_failed\treview_cancelled');
  const repos = (await Promise.all(args.map((a) => reposOf(a, since)))).flat();
  const lines = [];
  const line = async (repo) => {
    try {
      const m = await measure(repo, since);
      if (!m) return null;
      const r = m.review;
      return [repo, m.merged.prs, n(m.merged.p50), n(m.merged.p90), ...(r ? [r.runs, n(r.p50), n(r.p90), r.failed, r.cancelled] : ['none', '-', '-', '-', '-'])].join('\t');
    } catch (e) {
      // One repo that cannot be read must not hide the others, nor pass as measured.
      process.exitCode = 1;
      return `${repo}\tERROR ${e.message.split('\n')[0]}`;
    }
  };
  let next = 0;
  const worker = async () => {
    while (next < repos.length) {
      const i = next++;
      lines[i] = await line(repos[i]);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  console.log(lines.filter(Boolean).join('\n'));
}
