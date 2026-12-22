# Working in this repository

`npm run ci:local` runs everything CI runs: the skill checks, then their tests.

- A skill lives in `plugins/<plugin>/skills/<skill>/`: `SKILL.md` and `CHANGELOG.md`.
- Changing a skill: raise `metadata.version`, add that version at the top of its `CHANGELOG.md`, and
  add a changeset (`npm run changeset`) for the plugin.
- A new check needs a broken example in `fixtures/` and a test that sees it fail.
- This repository is public. Leave out names of private repositories.
