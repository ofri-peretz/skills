// Copies every skill a source's plugin manifest lists, byte for byte, at one commit (spec R6).
// `node scripts/vendor.mjs <source> <commit> [root]`; sources and pinned hashes are in vendor.json.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** One hash over a folder's file names and bytes. Refuses symlinks: they can point outside it. */
export function hashDir(dir) {
  const hash = createHash('sha256');
  for (const name of readdirSync(dir, { recursive: true }).map((n) => n.replaceAll('\\', '/')).sort()) {
    const stat = lstatSync(join(dir, name));
    if (stat.isSymbolicLink()) throw new Error(`${join(dir, name)} is a symlink`);
    if (stat.isFile()) hash.update(`${name}\0${stat.size}\0`).update(readFileSync(join(dir, name)));
  }
  return hash.digest('hex');
}

export const readVendor = (root) =>
  existsSync(join(root, 'vendor.json')) ? JSON.parse(readFileSync(join(root, 'vendor.json'), 'utf8')) : {};

export function vendor(source, commit, root) {
  const all = readVendor(root);
  const entry = all[source];
  if (!entry) throw new Error(`no "${source}" in vendor.json`);
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('give the full 40-character commit');
  const tmp = mkdtempSync(join(tmpdir(), 'vendor-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', ['-C', tmp, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    git('init', '-q');
    git('fetch', '-q', '--depth', '1', entry.repo, commit);
    git('-c', 'core.autocrlf=false', 'checkout', '-q', 'FETCH_HEAD');

    const plugins = join(root, 'plugins');
    const skills = join(plugins, entry.plugin, 'skills');
    const taken = (existsSync(plugins) ? readdirSync(plugins, { withFileTypes: true }) : [])
      .map((p) => join(plugins, p.name, 'skills'))
      .filter(existsSync)
      .flatMap((s) => readdirSync(s).filter((n) => s !== skills || !Object.hasOwn(entry.skills, n)));

    // Everything is checked before anything in the repo changes.
    const next = {};
    const from = {};
    for (const path of JSON.parse(readFileSync(join(tmp, '.claude-plugin/plugin.json'), 'utf8')).skills) {
      const dir = resolve(tmp, path);
      const name = basename(dir);
      if (!dir.startsWith(join(tmp, 'skills') + sep)) throw new Error(`${path} is outside the source's skills folder`);
      if (taken.includes(name) || next[name]) throw new Error(`a skill named "${name}" is already here`);
      next[name] = hashDir(dir);
      from[name] = dir;
    }
    const license = readFileSync(join(tmp, 'LICENSE'), 'utf8').trim();

    for (const name of Object.keys(entry.skills)) rmSync(join(skills, name), { recursive: true, force: true });
    for (const [name, dir] of Object.entries(from)) cpSync(dir, join(skills, name), { recursive: true });
    all[source] = { ...entry, commit, license, skills: next };
    writeFileSync(join(root, 'vendor.json'), `${JSON.stringify(all, null, 2)}\n`);
    writeFileSync(join(root, 'NOTICE'), notice(all));
    return Object.keys(next).length;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export const notice = (all) =>
  `This repository contains skills by other authors, unchanged, under their own licenses.\n${Object.values(all)
    .filter((e) => e.commit)
    .map((e) => `\n${'='.repeat(72)}\n${e.repo} at ${e.commit}\nin plugins/${e.plugin}/skills: ${Object.keys(e.skills).join(', ')}\n\n${e.license}\n`)
    .join('')}`;

/** What differs from the pinned copies. */
export function checkVendored(root) {
  const all = readVendor(root);
  const out = Object.entries(all).flatMap(([source, { plugin, commit, skills }]) =>
    Object.entries(skills).flatMap(([name, hash]) => {
      const dir = join(root, 'plugins', plugin, 'skills', name);
      const at = relative(root, dir);
      if (!existsSync(dir)) return [`${at}: missing; vendor.json lists it from ${source}`];
      return hashDir(dir) === hash ? [] : [`${at}: differs from ${source}@${commit.slice(0, 7)}; run scripts/vendor.mjs, or make it ours with a winning eval`];
    }),
  );
  if (Object.keys(all).length && readFileIf(join(root, 'NOTICE')) !== notice(all)) out.push('NOTICE does not match vendor.json; run scripts/vendor.mjs');
  return out;
}

const readFileIf = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, commit, root = '.'] = process.argv.slice(2);
  try {
    console.log(`${vendor(source, commit, resolve(root))} skills vendored from ${source}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
