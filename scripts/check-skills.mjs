// Static gates for every skill (spec R2, R3, R5). `node scripts/check-skills.mjs [root] [--base <ref>]`
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkEval } from './eval.mjs';
import { checkVendored, readVendor } from './vendor.mjs';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const EMPHASIS = /\b(IMPORTANT|CRITICAL|MUST|NEVER|ALWAYS)\b/;
const MANDATE = /\balways (use|run|call|invoke)\b|\bbefore every (reply|response|message|answer)\b/i;

/**
 * Reads frontmatter as a strict subset of YAML: `key: value`, plus one nested level.
 * ponytail: no block scalars or multi-line values; they are refused, never misread. Use the `yaml`
 * package if a skill needs them.
 */
export function frontmatter(text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!block) throw new Error('no frontmatter block');
  const data = {};
  let parent = null;
  for (const line of block[1].split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const m = line.match(/^( {2})?([A-Za-z][\w-]*):(?: +(.*?))?\s*$/);
    if (!m) throw new Error(`cannot read "${line}"`);
    const [, nested, key, raw = ''] = m;
    if (nested && !parent) throw new Error(`"${key}" is indented under nothing`);
    const target = nested ? parent : data;
    if (Object.hasOwn(target, key)) throw new Error(`"${key}" appears twice`);
    if (!nested) parent = null;
    if (raw === '' && !nested) target[key] = parent = {};
    else target[key] = scalar(key, raw);
  }
  return data;
}

function scalar(key, raw) {
  if (/^"(?:[^"\\]|\\.)*"$/.test(raw)) return JSON.parse(raw);
  if (/^'(?:[^']|'')*'$/.test(raw)) return raw.slice(1, -1).replaceAll("''", "'");
  if (/^\[[^[\]{}"'#]*\]$/.test(raw) && !raw.includes(': ')) return raw;
  if (raw === '' || /^[[\]{}"'`&*!|>%@#,]|^[-?:] /.test(raw) || /: |:$| #/.test(raw))
    throw new Error(`quote the value of "${key}"`);
  return raw;
}

/** The text a reader takes as instruction: no code, and no quoted example. */
const prose = (body) =>
  body
    .replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
    .replace(/`[^`]*`/g, '')
    .replace(/"[^"\n]*"/g, '');

export function skillDirs(root) {
  const dirs = (p) =>
    existsSync(p) ? readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(p, e.name)) : [];
  return dirs(join(root, 'plugins')).flatMap((p) => dirs(join(p, 'skills')));
}

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
};

export function checkSkill(dir) {
  const file = join(dir, 'SKILL.md');
  if (!existsSync(file)) return ['no SKILL.md'];
  const text = readFileSync(file, 'utf8');
  let data;
  try {
    data = frontmatter(text);
  } catch (e) {
    return [`frontmatter: ${e.message}`];
  }
  const out = [];
  const { name, description, metadata } = data;
  if (name !== basename(dir)) out.push(`name "${name}" does not match the folder "${basename(dir)}"`);
  if (typeof description !== 'string') out.push('no description');
  else if (description.length > 250) out.push(`description is ${description.length} characters; the limit is 250`);
  const body = prose(text.replace(/^---[\s\S]*?\n---/, ''));
  const shout = body.match(EMPHASIS);
  if (shout) out.push(`"${shout[0]}" in capitals; say why instead`);
  const mandate = body.match(MANDATE);
  if (mandate) out.push(`mandate line ("${mandate[0]}"); it costs a round trip on every task`);
  const version = metadata?.version;
  if (!SEMVER.test(version ?? '')) out.push('metadata.version is not a semver version');
  else {
    const log = join(dir, 'CHANGELOG.md');
    const latest = existsSync(log) && readFileSync(log, 'utf8').match(/^## (\S+)/m)?.[1];
    if (latest !== version) out.push(`CHANGELOG.md starts at ${latest || 'nothing'}, not ${version}`);
  }
  return out;
}

/** A skill whose files differ from `base` needs a higher version than it has there. */
export function checkBump(root, dir, base) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const path = relative(root, dir).replaceAll('\\', '/');
  if (!git('ls-tree', base, '--', `${path}/SKILL.md`)) return [];
  if (!git('diff', '--name-only', base, '--', path) && !git('ls-files', '-o', '--exclude-standard', '--', path)) return [];
  const was = frontmatter(git('show', `${base}:${path}/SKILL.md`)).metadata?.version;
  const now = frontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8')).metadata?.version;
  return newer(now, was) ? [] : [`changed since ${base} but its version is still ${was}`];
}

export function check(root, base) {
  const dirs = skillDirs(root);
  if (!dirs.length) return ['no skills found under plugins/*/skills'];
  // A vendored skill keeps its author's wording and has no version of ours: its bytes are the gate.
  const vendored = new Set(
    Object.values(readVendor(root)).flatMap((v) => Object.keys(v.skills).map((n) => join(root, 'plugins', v.plugin, 'skills', n))),
  );
  const own = dirs.filter((d) => !vendored.has(d)).flatMap((dir) => {
    const found = checkSkill(dir);
    if (base && !found.length) found.push(...checkBump(root, dir, base));
    if (!found.length) found.push(...checkEval(root, dir, base));
    return found.map((f) => `${relative(root, dir)}: ${f}`);
  });
  return [...own, ...checkVendored(root)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--base');
  const base = at >= 0 ? args.splice(at, 2)[1] : args.length ? null : mergeBase();
  const root = resolve(args[0] ?? '.');
  const problems = check(root, base);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`${skillDirs(root).length} skills pass`);
}

function mergeBase() {
  return execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { encoding: 'utf8' }).trim();
}
