# Working in this repository

`npm run ci:local` runs everything CI runs: the skill checks, then their tests.

- A skill lives in `plugins/<plugin>/skills/<skill>/`: `SKILL.md` and `CHANGELOG.md`.
- Changing a skill: raise `metadata.version`, add that version at the top of its `CHANGELOG.md`, and
  add a changeset (`npm run changeset`) for the plugin. Then `npm run eval -- <skill>`, and commit the
  result: the check fails when it is missing, older than the skill or its cases, or lower than on
  `main`.
- Eval cases are in `plugins/<plugin>/evals/<skill>/`. `loads` and `skips` test when Claude picks the
  skill up; `task` tests what it does. A skill with `disable-model-invocation` runs only when typed,
  so its `task` case types the command and it has no `loads` case.
- Skills listed in `vendor.json` are another author's, byte for byte. To update them:
  `node scripts/vendor.mjs <source> <commit>` and a changeset. To edit or drop one, make it ours
  first, with an eval our version wins.
- All plugins share one version. `npm run version` applies the changesets on a `chore(release)` branch; a
  person merges that PR, and `release.yml` then creates the `v<version>` release.
- A new check needs a broken example in `fixtures/` and a test that sees it fail.
- This repository is public. Leave out names of private repositories.
- `.github/workflows/watch.yml` runs `scripts/watch.mjs` daily and files a `watch:<source>` issue for each
  change at a source. Taking one: change our skill and run `node scripts/watch.mjs <source> --accept` in the
  same PR. Not taking it: close the issue.
- `npm run sync` opens or updates one `chore/skills-sync` PR in each of our repos with the latest release;
  add repo names to limit it, `-- --check` to list the repos that are behind or stuck. Run it after each
  release. Whoever runs it owns those PRs until they merge.
