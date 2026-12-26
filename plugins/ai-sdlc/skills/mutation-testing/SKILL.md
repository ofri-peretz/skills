---
name: mutation-testing
description: Mutation-test changed code with oxmutate, on this machine and in a container. Use before pushing a change to logic, to check whether tests catch real bugs, or when asked to put mutation testing in CI.
metadata:
  version: 1.0.0
---

# Mutation testing: local, in a container, on what changed

A run is too expensive to gate a pull request, and a nightly run queues on the same runners the pull
requests wait for. So **mutants run on the developer's machine**. CI may read a stored score file; it
starts no mutants, on any trigger.

1. **Scope.** List the changed source files that hold logic: `git diff --name-only origin/main...HEAD`.
   Only tests, docs, config or types changed: say so and stop.
2. **Run** on those files alone, through the repo's own script when `package.json` has one (`mutate`,
   `mutation`), else `npx oxmutate run --container`. The container keeps thousands of short file
   writes and process starts away from the host's virus scanner. Without Docker, report the run as
   not done.
3. **Read the survivors:** `npx oxmutate survivors --json`.
4. **Kill each one** with a test of behaviour a caller can see, then run again. A mutant that changes
   nothing a caller can see is equivalent: simplify the code so it cannot exist, or record why.
   Done when every survivor on a changed line is killed or recorded.
5. **Scores only rise.** When a stored score would drop, add the missing test; the stored number stays.

Report: files covered, score before and after, survivors left and why.

## Asked to add it to CI

Offer this skill in its place: a pre-push hook or a local schedule can start the run, and the pull
request carries the score.

## Gotchas

- One run at a time. It uses every core it is given, and pushes wait behind it.
- A mutant counts as killed when the suite fails for any reason: check that the unmutated run is
  green first.
- `npx oxmutate prune` removes the containers and volumes a stopped run leaves behind.
