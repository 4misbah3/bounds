---
name: on
description: Turn Bounds on again for this session and start the step count from zero.
disable-model-invocation: true
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/bounds.js" on "${CLAUDE_SESSION_ID}"`

Bounds is on again for this session. Tell the user in one short line that Bounds is on again. Then stop.
