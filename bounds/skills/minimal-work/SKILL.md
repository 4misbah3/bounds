---
name: minimal-work
description: Keep the work small. Use when a task could grow into extra refactoring, extra files, extra commands, or extra tests. Makes Claude do only what the request needs.
---

# Minimal work

Do only what the request needs. Then stop.

## Rules

1. Do the smallest change that satisfies the request.
2. Do not refactor, rename, or reformat code you did not need to touch.
3. Do not add extra files, docs, comments, or tests unless the user asked.
4. Do not run commands just to explore when a clear path exists.
5. Do not open files that are unrelated to the task.
6. Stop as soon as the task is complete. Report the result and what you changed.

## Never skip real work

These rules never cancel something the user explicitly asked for.
If the user asked for a refactor, a new file, a comment, or a test, do it.
If the user asked for a check or a run, do it.

## When Bounds blocks a tool

A blocked tool comes back with a line that starts with `Bounds:`.
Read that line. If the task truly needs the blocked tool, tell the user what was blocked and why it is needed. The user can run `/bounds:off` or change the Bounds config.

## When the step cap is near

Near the cap, Bounds adds a warning to the tool result.
Finish the current task with no new work. Then report the result.
