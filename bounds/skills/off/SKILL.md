---
name: off
description: Turn Bounds off for the rest of this session so no tool is blocked and calls are not counted.
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/bounds.js" off "${CLAUDE_SESSION_ID}"`

Bounds is off for this session. Tell the user in one short line that Bounds is off for this session. Run `/bounds:on` to turn it back on. Then stop.
