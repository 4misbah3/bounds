---
name: config
description: Show the Bounds config file path, the current profile, and the step cap.
disable-model-invocation: true
---

Show the user this short summary. Do not run tools.

- Config file: `C:\Users\<You>\.bounds\config.json` (on other systems: `~/.bounds/config.json`)
- Default config: `{"enabled": true, "profile": "balanced", "maxToolCalls": null, "graceCalls": 3}`
- `profile`: `balanced` (25 calls per prompt) or `strict` (12 calls per prompt)
- `enabled`: set to `false` to turn all Bounds hooks off
- `/bounds:off` turns Bounds off for the rest of this session. `/bounds:on` turns it on again.
