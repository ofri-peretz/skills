// Files a `watch:<source>` issue for each thing a source added or changed (spec R7).
// `node scripts/watch.mjs <source>...` files issues; `--accept` instead stores what the source holds
// now in watch-state/<source>.json, the baseline later runs compare with.
// The run writes only issues: an issue carries the version it is about, so a change is filed once,
// and closing the issue is how to say no to it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SOURCES = {
  'anthropic-engineering': { list: 'https://www.anthropic.com/engineering', articles: 'https://www.anthropic.com/research' },
  'claude-dev': { list: 'https://claude.dev/blog' },
  'ai-native-sdlc': { page: 'https://claude.com/resources/articles/the-ai-native-sdlc-playbook' },
  'mattpocock-skills': { repo: 'mattpocock/skills', skills: 'skills/' },
  superpowers: { repo: 'obra/superpowers', skills: 'skills/' },
  'spec-kit': { repo: 'github/spec-kit', files: 'templates/' },
};
const MAX = 25;

/** The articles a listing page links to: { slug: "published" }. `at` is where they live, if not under the page. */
export function articles(html, url, at = url) {
  const base = new URL(at).pathname;
  const found = {};
  for (const [, href] of html.matchAll(/href="([^"#?]+)/g)) {
    if (!URL.canParse(href, url)) continue;
    const u = new URL(href, url);
    const slug = u.pathname.slice(base.length + 1).replace(/\/$/, '');
    if (u.host === new URL(at).host && u.pathname.startsWith(`${base}/`) && /^[a-z0-9][\w-]*$/i.test(slug)) found[slug] = 'published';
  }
  return found;
}

/** A page's own text, so a new script or menu link is not a change. */
export function pageText(html) {
  const main = html.match(/<main[\s>][\s\S]*<\/main>/)?.[0];
  if (!main) throw new Error('the page has no <main>');
  return main.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The skill folders or files of a repo, each with its git hash: { path: sha }. */
export function treeItems({ tree, truncated }, { skills, files }) {
  if (truncated) throw new Error('GitHub cut the file list short');
  const isSkill = new Set(tree.filter((e) => e.path.endsWith('/SKILL.md')).map((e) => e.path.slice(0, -'/SKILL.md'.length)));
  const keep = (e) => (skills ? e.path.startsWith(skills) && isSkill.has(e.path) : e.type === 'blob' && e.path.startsWith(files));
  return Object.fromEntries(tree.filter(keep).map((e) => [e.path, e.sha]));
}

/** What to file. An article that left its listing page is old, not removed. */
export function changes(before, now, source) {
  const list = Object.entries(now)
    .filter(([id, hash]) => before[id] !== hash)
    .map(([id, hash]) => ({ id, hash, kind: id in before ? 'changed' : 'new' }));
  if (source.repo) for (const id of Object.keys(before)) if (!(id in now)) list.push({ id, hash: 'gone', kind: 'removed' });
  return list;
}

export function link(source, id) {
  if (source.repo) return `https://github.com/${source.repo}/commits/HEAD/${id}`;
  return source.list ? `${source.articles ?? source.list}/${id}` : source.page;
}

/** One issue per change: nothing if this version was filed, open or closed; an open issue about an
 *  older version of the same thing is brought up to date. */
export function plan(name, source, list, issues) {
  return list.flatMap(({ id, hash, kind }) => {
    const mark = `<!-- watch ${name} ${id} ${hash} -->`;
    if (issues.some((i) => i.body.includes(mark))) return [];
    const open = issues.find((i) => i.state === 'OPEN' && i.body.includes(`<!-- watch ${name} ${id} `));
    const body = [
      `\`${id}\` is ${kind} at its source: ${link(source, id)}`,
      '',
      `Take it: change our skill in a PR through the usual checks, with \`node scripts/watch.mjs ${name} --accept\` in the same PR.`,
      'Leave it: close this issue. This version is not filed again.',
      '',
      mark,
    ].join('\n');
    return [{ number: open?.number, title: `watch(${name}): ${id} ${kind}`, body }];
  });
}

async function read(source) {
  if (source.repo) return treeItems(JSON.parse(gh('api', `repos/${source.repo}/git/trees/HEAD?recursive=1`)), source);
  const url = source.list ?? source.page;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const html = await res.text();
  return source.list ? articles(html, url, source.articles) : { page: createHash('sha256').update(pageText(html)).digest('hex') };
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });

async function watch(name, accept) {
  const source = SOURCES[name];
  if (!source) throw new Error(`no source "${name}"; there are ${Object.keys(SOURCES).join(', ')}`);
  const state = join(fileURLToPath(new URL('..', import.meta.url)), 'watch-state', `${name}.json`);
  const now = await read(source);
  if (!Object.keys(now).length) throw new Error('found nothing at the source; its layout may have changed');
  if (accept) {
    writeFileSync(state, `${JSON.stringify(now, null, 2)}\n`);
    return `${Object.keys(now).length} items stored`;
  }
  if (!existsSync(state)) throw new Error('no baseline; run it with --accept first');
  const list = changes(JSON.parse(readFileSync(state, 'utf8')), now, source);
  if (list.length > MAX) throw new Error(`${list.length} changes at once; read them by hand, then run it with --accept`);
  if (!list.length) return 'nothing new';
  const label = `watch:${name}`;
  gh('label', 'create', label, '--force', '--description', `Changes at ${source.repo ?? source.list ?? source.page}`);
  const issues = JSON.parse(gh('issue', 'list', '--label', label, '--state', 'all', '--limit', '1000', '--json', 'number,state,body'));
  const todo = plan(name, source, list, issues);
  for (const { number, title, body } of todo) {
    if (number) gh('issue', 'edit', String(number), '--title', title, '--body', body);
    else gh('issue', 'create', '--label', label, '--title', title, '--body', body);
  }
  return `${list.length} changes, ${todo.length} filed`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const accept = args.includes('--accept');
  const names = args.filter((a) => a !== '--accept');
  // One source that fails must not hide the others.
  for (const name of names.length ? names : Object.keys(SOURCES)) {
    try {
      console.log(`${name}: ${await watch(name, accept)}`);
    } catch (e) {
      console.error(`${name}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}
