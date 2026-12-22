// Opens or updates one PR per repo that carries the latest release's skills, the hookset pin and
// what `hookset init --claude` writes (spec R9). `--check` changes nothing and exits 1 naming the
// repos that are behind or whose sync PR is stuck (R10). Name repos to limit a run to them.
// Runs on our machine with our own `gh` login: `node scripts/sync.mjs [--check] [owner/repo...]`.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BRANCH = 'chore/skills-sync';
const OWNERS = ['ofri-peretz', 'ringosec'];
const SELF = 'ofri-peretz/skills';
const LOCK = '.claude/skills.lock';
const CONFIG = '.claude/hookset.json';
const DAY = 24 * 60 * 60 * 1000;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A hash of a skill's words. Repos run Prettier over their copies, and a new quote style or table
 * padding is not an edit, so whitespace and the marks Prettier rewrites are left out. */
export function textHash(dir) {
  const hash = createHash('sha256');
  for (const name of readdirSync(dir, { recursive: true }).map((n) => n.replaceAll('\\', '/')).sort()) {
    if (!statSync(join(dir, name)).isFile()) continue;
    const text = readFileSync(join(dir, name), 'utf8').replace(/<!-- Vendored from [\s\S]*?-->/g, '');
    hash.update(`${name}\0${text.replace(/[\s'"`*_|\-,;()]/g, '')}\0`);
  }
  return hash.digest('hex');
}

const releaseSkills = (release) =>
  Object.fromEntries(
    readdirSync(join(release, 'plugins')).flatMap((p) => {
      const dir = join(release, 'plugins', p, 'skills');
      return existsSync(dir) ? readdirSync(dir).map((s) => [s, join(dir, s)]) : [];
    }).sort(),
  );

/** Puts the release's skills in a checkout. Returns the skills left alone because the repo wrote or edited them. */
function copySkills(repo, release, tag, shipped) {
  const lockPath = join(repo, LOCK);
  const before = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')).skills : {};
  const skills = releaseSkills(release);
  const lock = {};
  const kept = [];
  for (const name of [...new Set([...Object.keys(before), ...Object.keys(skills)])].sort()) {
    const to = join(repo, '.claude/skills', name);
    const now = existsSync(to) ? textHash(to) : null;
    const next = skills[name] ? textHash(skills[name]) : null;
    // shipped: hashes of every copy hookset ever wrote, for repos from before there was a lock.
    const ours = now === null || now === next || now === before[name] || (!before[name] && shipped[name]?.includes(now));
    if (!ours) {
      kept.push(name);
      if (before[name]) lock[name] = before[name];
      continue;
    }
    if (next) lock[name] = next;
    if (now === next) continue;
    rmSync(to, { recursive: true, force: true });
    if (next) cpSync(skills[name], to, { recursive: true });
  }
  mkdirSync(join(repo, '.claude/skills'), { recursive: true });
  cpSync(join(release, 'NOTICE'), join(repo, '.claude/skills/NOTICE'));
  writeFileSync(lockPath, `${JSON.stringify({ release: tag, skills: lock }, null, 2)}\n`);
  return kept;
}

function pinHookset(repo, version) {
  const workflows = join(repo, '.github/workflows');
  const files = existsSync(workflows) ? readdirSync(workflows).map((f) => join(workflows, f)) : [];
  for (const file of [join(repo, 'lefthook.yml'), ...files]) {
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const text = readFileSync(file, 'utf8');
    const next = text.replace(/((?:ref: |\.ya?ml@)["']?hookset@)\d+\.\d+\.\d+/g, `$1${version}`);
    if (next !== text) writeFileSync(file, next);
  }
}

/** The context ceiling only goes down by itself, so raise it by what the sync added, and only that.
 * A repo that was over its ceiling before stays over it. */
function raiseCeiling(repo, before, tokens) {
  const path = join(repo, CONFIG);
  const config = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const next = before.ceiling === undefined ? tokens : before.ceiling + tokens - before.tokens;
  if (config.context?.tokens === next) return;
  writeFileSync(path, `${JSON.stringify({ ...config, context: { ...config.context, tokens: next } }, null, 2)}\n`);
}

/** Commits the sync on its branch and pushes it if that changes anything. Never touches the default branch. */
export function syncRepo({ url, base, release, tag, shipped, hookset, git: config = [] }) {
  const tmp = mkdtempSync(join(tmpdir(), 'sync-'));
  try {
    const repo = join(tmp, 'repo');
    const git = (...args) => run('git', [...config, ...args], repo);
    // Without file contents rather than shallow: merging the default branch in needs the history.
    run('git', ['clone', '-q', '--filter=blob:none', '--branch', base, url, repo]);
    const version = readFileSync(join(release, 'lefthook.yml'), 'utf8').match(/ref: hookset@(\d+\.\d+\.\d+)/)[1];
    const before = hookset.context(repo, version);
    const open = git('ls-remote', '--heads', 'origin', BRANCH) !== '';
    if (open) {
      git('switch', '-q', BRANCH);
      // On a conflict main wins, and the steps below put the sync back on top.
      git('merge', '-q', '-X', 'theirs', '-m', `chore(deps): merge ${base} into the skills sync`, `origin/${base}`);
    } else git('switch', '-q', '-c', BRANCH);

    pinHookset(repo, version);
    hookset.init(repo, version);
    const kept = copySkills(repo, release, tag, shipped);
    const { tokens } = hookset.context(repo, version);
    raiseCeiling(repo, before, tokens);

    git('add', '-A');
    if (git('status', '--porcelain')) {
      git('commit', '-q', '-m', `chore(deps): sync skills and hooks to ${tag}\n\nVerified-by: none (generated by the skills sync; this PR's CI checks it)`);
    }
    const differs = git('diff', '--name-only', `origin/${base}`, 'HEAD') !== '';
    const pushed = differs && !(open && git('rev-parse', 'HEAD') === git('rev-parse', `origin/${BRANCH}`));
    if (pushed) git('push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
    return { pushed, differs, kept, added: tokens - before.tokens };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Why a repo is not done, in words. Empty when it has the release and no stuck sync PR. */
export function problems({ lock, pr }, tag, now) {
  const list = [];
  if (!lock) list.push('never synced');
  else if (lock.release !== tag) list.push(`behind: has ${lock.release}, latest is ${tag}`);
  if (!pr) return list;
  const bad = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
  if ((pr.statusCheckRollup ?? []).some((c) => bad.has(c.conclusion || c.state))) list.push(`sync PR is red: ${pr.url}`);
  if (pr.mergeable === 'CONFLICTING') list.push(`sync PR is in conflict: ${pr.url}`);
  if (now - Date.parse(pr.createdAt) > DAY) list.push(`sync PR is open for more than a day: ${pr.url}`);
  return list;
}

export function inScope({ nameWithOwner, defaultBranchRef, repositoryTopics }) {
  const [owner, name] = nameWithOwner.split('/');
  const skip = name === owner || name === '.github' || nameWithOwner === SELF;
  return !skip && Boolean(defaultBranchRef?.name) && !(repositoryTopics ?? []).some((t) => t.name === 'no-skills-sync');
}

const gh = (...args) => run('gh', args);
const ghJson = (...args) => JSON.parse(gh(...args));

const openPr = (repo) => ghJson('pr', 'list', '--repo', repo, '--head', BRANCH, '--json', 'url,createdAt,mergeable,statusCheckRollup')[0];

function readLock(repo) {
  try {
    return JSON.parse(gh('api', `repos/${repo}/contents/${LOCK}`, '-H', 'Accept: application/vnd.github.raw'));
  } catch (error) {
    if (/HTTP 404/.test(error.stderr)) return null;
    throw error;
  }
}

/** The numbers in what `hookset context --json` prints. */
export function readContext(out) {
  const { tokens, ceiling } = JSON.parse(out || '{}').data ?? {};
  if (typeof tokens !== 'number') throw new Error('hookset context printed no token count');
  return { tokens, ceiling };
}

const npx = (dir, version, ...args) => run('npx', ['-y', `hookset@${version}`, ...args], dir);
const hookset = {
  init: (dir, version) => npx(dir, version, 'init', '--claude'),
  /** What every session in the repo loads, and the repo's ceiling for it. */
  context(dir, version) {
    let out;
    try {
      out = npx(dir, version, 'context', '--json');
    } catch (error) {
      // It exits 1 when the repo is over its ceiling or has none, and still prints the measure.
      out = error.stdout;
    }
    return readContext(out);
  },
};

const body = (tag, kept, added) => `Brings this repo's shared skills and hooks to [${tag}](https://github.com/${SELF}/releases/tag/${tag}).

- **Skills:** the release's skills are copied into \`.claude/skills\`. \`${LOCK}\` records which.
- **Hooks:** the hookset pin, and what \`hookset init --claude\` writes.
- **Context:** ${added} more tokens in every session. The ceiling in \`${CONFIG}\` goes up by the same number.
${kept.length ? `- **Left alone, because this repo wrote or edited them:** ${kept.map((k) => `\`${k}\``).join(', ')}. An edit worth sharing belongs in [${SELF}](https://github.com/${SELF}).\n` : ''}
Generated by \`npm run sync\` in ${SELF}. A skill edited here is left alone by later syncs.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
`;

/** Syncs one repo and returns the line to report. */
function sync(repo, base, release, tag, shipped) {
  const { differs, kept, added } = syncRepo({ url: `https://github.com/${repo}.git`, base, release, tag, shipped, hookset });
  if (!differs) return 'up to date';
  const title = `chore(deps): sync skills and hooks to ${tag}`;
  let url = openPr(repo)?.url;
  if (url) gh('pr', 'edit', url, '--title', title, '--body', body(tag, kept, added));
  else url = gh('pr', 'create', '--repo', repo, '--base', base, '--head', BRANCH, '--title', title, '--body', body(tag, kept, added));
  const gated = ghJson('api', `repos/${repo}/rules/branches/${base}`).some((r) => r.type === 'required_status_checks');
  if (!gated) return `${url} (no required check, so merge it by hand once green)`;
  gh('pr', 'merge', url, '--auto', '--squash');
  return `${url} (merges when green)`;
}

function main(args) {
  const check = args.includes('--check');
  const only = args.filter((a) => !a.startsWith('--'));
  const tag = ghJson('release', 'view', '--repo', SELF, '--json', 'tagName').tagName;
  const repos = OWNERS.flatMap((o) =>
    ghJson('repo', 'list', o, '--source', '--no-archived', '--limit', '200', '--json', 'nameWithOwner,defaultBranchRef,repositoryTopics'),
  ).filter(inScope).filter((r) => !only.length || only.includes(r.nameWithOwner));
  const missing = only.filter((o) => !repos.some((r) => r.nameWithOwner === o));
  if (missing.length) throw new Error(`not in scope: ${missing.join(', ')}`);

  const shipped = JSON.parse(readFileSync(new URL('./hookset-skills.json', import.meta.url), 'utf8'));
  const release = mkdtempSync(join(tmpdir(), 'release-'));
  let failed = 0;
  try {
    if (!check) run('git', ['clone', '-q', '--depth', '1', '--branch', tag, `https://github.com/${SELF}.git`, release]);
    for (const { nameWithOwner: repo, defaultBranchRef } of repos) {
      try {
        const found = check ? problems({ lock: readLock(repo), pr: openPr(repo) }, tag, Date.now()) : [];
        if (found.length) failed++;
        if (!check) console.log(`${repo}: ${sync(repo, defaultBranchRef.name, release, tag, shipped)}`);
        else if (found.length) console.log(`${repo}: ${found.join('; ')}`);
      } catch (error) {
        const why = `${error.stderr || error.message}`.trim();
        if (/rate limit/i.test(why)) throw new Error(`GitHub sent a rate-limit warning at ${repo}; the rest was not run`);
        failed++;
        console.log(`${repo}: failed: ${why}`);
      }
    }
  } finally {
    rmSync(release, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} of ${repos.length} repos need work` : `${repos.length} repos done (${tag})`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.stderr || error.message}`.trim());
    process.exitCode = 1;
  }
}
