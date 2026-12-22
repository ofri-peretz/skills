// Changesets bumps plugins/<name>/package.json. This copies that version into plugin.json and
// marketplace.json, and into the root package.json, which names the release: all plugins share one
// version (`fixed` in .changeset/config.json). With --check it exits 1 when they differ. Root
// defaults to the current folder.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const root = args.find((a) => !a.startsWith('--')) ?? '.';
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const write = (p, data) => writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`);

const marketPath = join(root, '.claude-plugin/marketplace.json');
const market = read(marketPath);
const rootPath = join(root, 'package.json');
const rootPkg = read(rootPath);
const released = rootPkg.version;
const problems = [];
const folders = readdirSync(join(root, 'plugins'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
for (const name of folders) {
  const pluginPath = join(root, 'plugins', name, '.claude-plugin/plugin.json');
  const { version } = read(join(root, 'plugins', name, 'package.json'));
  const entry = market.plugins.find((p) => p.name === name);
  if (!entry || !existsSync(pluginPath)) {
    problems.push(`${name}: missing from marketplace.json or has no plugin.json`);
    continue;
  }
  if (checkOnly && released !== version) problems.push(`root package.json is ${released}, ${name} ${version}`);
  rootPkg.version = version;
  const plugin = read(pluginPath);
  if (plugin.version === version && entry.version === version) continue;
  if (checkOnly) problems.push(`${name}: package.json is ${version}, plugin.json ${plugin.version}, marketplace.json ${entry.version}`);
  plugin.version = entry.version = version;
  if (!checkOnly) write(pluginPath, plugin);
}
for (const { name } of market.plugins) if (!folders.includes(name)) problems.push(`${name}: in marketplace.json but not in plugins/`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
if (!checkOnly) {
  write(marketPath, market);
  write(rootPath, rootPkg);
}
