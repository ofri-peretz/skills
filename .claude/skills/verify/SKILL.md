---
name: verify
description: Boot this repo's app or CLI, drive the change the way a user would, and check what it shows. Use before every commit that changes behaviour, and as the smoke test after a fix.
---

# Verify a change by running it

Tests say the parts work; this skill says the feature works. Run it before committing a change that
a user could notice, and paste what you saw (the command and its output, or the screenshot) into
the commit's `Verified-by:` receipt or the PR's "How this was checked".

## Boot

Nothing to start. Install the plugin into an empty Claude profile, so your own settings stay as they are:

```bash
export CLAUDE_CONFIG_DIR=$(mktemp -d)
claude plugin marketplace add "$PWD"
claude plugin install ai-sdlc@ofri-skills
```

It takes a few seconds and needs no login.

## Drive and inspect

`claude plugin list` shows the plugin, its version and whether it loaded. Then run
`find "$CLAUDE_CONFIG_DIR/plugins/cache" -name SKILL.md` and compare it with the skills you changed.

## Feature map

| Feature | Reach it by | Working means |
| --- | --- | --- |
| Marketplace | `claude plugin validate --strict .` | Exit 0 |
| Plugin install | the Boot commands | `claude plugin list` shows it enabled, at the version in its `package.json` |
| Skills | the `find` above | Every folder in `plugins/ai-sdlc/skills` is there |
| Checks | `npm run ci:local` | Exit 0, and each broken fixture is rejected |

## When it fails

Fix the code, not this skill. If the skill itself is wrong (a step that no longer boots), fix the
skill in its own commit and say so. After three failed rounds, stop and show the person the output.
