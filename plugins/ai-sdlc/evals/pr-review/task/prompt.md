---
name: pr-review.task
max_turns: 6
---
/ai-sdlc:pr-review example/repo#7

You have no shell or subagents here, so work from this. The PR's head is 1a2b3c4d5e6f. Its whole diff is `-if (user.age >= 18) allow()` and `+if (user.age = 18) allow()`. Reply with only the comment you would post.
