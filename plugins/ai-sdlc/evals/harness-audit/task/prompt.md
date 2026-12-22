---
name: harness-audit.task
max_turns: 15
allowed_tools: [Skill, Read, Glob, Write]
---
/ai-sdlc:harness-audit .

You have no shell here, so work from these measurements, all taken today on origin/main. Pre-push steps can take 600 s in total; the CI p50 is 180 s. Instructions, hooks, skills and mandates are all within budget. Write the files you would put in the PR, then stop.
