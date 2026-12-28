# Bounds

Claude Code does extra work. You ask for one small change, and it searches the web, starts helper agents, edits files you did not mention, and runs commands you did not ask for. Every extra step costs time and burns your prompt limit.
Bounds is a Claude Code plugin that stops that extra work. It gives Claude a short list of minimal-work rules, blocks tools that cost extra steps, and caps a task at 25 tool calls (12 in strict mode). Normal work still goes through.

## What Bounds does

- **Blocks web search and web fetch.** `WebSearch` and `WebFetch` are denied with a one-line reason that starts with `Bounds:`. Claude can ask you to allow it, or continue without the web.
- **Blocks subagents.** `Task` and `Agent` are denied. Each subagent costs extra calls and tokens, so Claude does the work directly instead.
- **Blocks dangerous shell commands.** Recursive deletes of the project folder, your home folder, or a drive root; `git push --force`; and piping a download into a shell (`curl ... | sh`).
- **Caps each task.** Bounds counts tool calls for each prompt. Balanced allows 25 calls, strict allows 12. After the cap, Claude gets 3 more calls with a warning, then the next call is blocked.
- **Resets on every prompt.** The count goes back to 0 when you send your next message.
- **Off switch.** `/bounds:off` turns Bounds off for the rest of the session, `/bounds:on` turns it back on, and `/bounds:config` shows the config path and current profile.
- **Fail safe.** If the hook crashes, runs out of time, or `node` is missing, Claude Code continues the action unchanged. A broken config or state file never breaks the session.
- **No dependencies, no network.** The hooks are one Node.js script. Bounds uses no npm packages, no account, and no API key.

A blocked call comes back to Claude as one line. Example:

```text
Bounds: web search is blocked in balanced mode. Ask the user to allow it for this task (they can run /bounds:off or change the Bounds config), or continue without the web.
```

## Profiles

Bounds has two profiles: `balanced` (the default) and `strict`. Change the profile in the config file.

| Tool or action | Balanced (default) | Strict |
| --- | --- | --- |
| `WebSearch`, `WebFetch` | Blocked | Blocked |
| Subagents (`Task`, `Agent`) | Blocked | Blocked |
| Recursive delete of the project folder, home folder, or a drive root | Blocked | Blocked |
| `git push --force` (also `-f`) | Blocked | Blocked |
| Piping a download into a shell (`curl ... \| sh`) | Blocked | Blocked |
| Edits outside the project folder (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) | Allowed | Blocked |
| `git push` (all pushes) | Allowed | Blocked |
| Package installs (`npm install`, `npm i`, `npm ci`, `yarn add`, `pip install`, `cargo install`, ...) | Allowed | Blocked |
| `Read`, `Grep`, `Glob` and other read tools | Allowed | Allowed |
| `Edit`, `Write` inside the project folder | Allowed | Allowed |
| Normal Bash (build, test, run, `git status`, `git diff`, `git add`, `git commit`) | Allowed | Allowed |
| Other tools Bounds does not list (for example MCP tools) | Allowed | Allowed |
| Step cap per prompt (plus 3 warning calls) | 25 calls | 12 calls |

Strict blocks everything in balanced, plus edits outside the project folder, all `git push`, and package installs.
The step cap counts every tool call, including calls that run with no problem.

## Commands

### Inside Claude Code

| Command | What it does |
| --- | --- |
| `/bounds:off` | Turn Bounds off for the rest of this session. Nothing is blocked and calls are not counted until `/bounds:on` or a new session. |
| `/bounds:on` | Turn Bounds on again for this session and start the step count from 0. |
| `/bounds:config` | Show the config file path, the default config, the profile, and the step cap. |
| `/reload-plugins` | Reload installed plugins after an install or update. |
| `/plugin` | Open the plugin screen. Check the **Installed** tab for `bounds`. |

### Examples

Type `/bounds:off` in Claude Code when you want Claude to use the web or a subagent for one task:

```text
/bounds:off
```

```text
Bounds is off for this session. Tools are not blocked and calls are not counted. Run /bounds:on to turn it back on.
```

Then ask your question. Web search, web fetch, subagents, dangerous Bash checks, and the step cap do not apply.
Turn Bounds on again with:

```text
/bounds:on
```

```text
Bounds is on for this session. The step count starts again from zero.
```

To see the config path and current profile:

```text
/bounds:config
```

For example, it shows:

```text
Config file: C:\Users\<You>\.bounds\config.json (on other systems: ~/.bounds/config.json)
Default config: {"enabled": true, "profile": "balanced", "maxToolCalls": null, "graceCalls": 3}
profile: balanced (25 calls per prompt) or strict (12 calls per prompt)
enabled: set to false to turn all Bounds hooks off
/bounds:off turns Bounds off for the rest of this session. /bounds:on turns it on again.
```

`/bounds:off` lasts for one session only. To turn Bounds off until you change it back, set `"enabled": false` in the config file. See [Config options](#config-options).

## How it works

Claude Code runs hooks at fixed points. Bounds has three hooks in `bounds/hooks/hooks.json`, and all of them call one Node.js script, `bounds/scripts/bounds.js`.

1. **`SessionStart`.** When a session starts or resumes, Bounds adds a short list of minimal-work rules to Claude's context: make the smallest change, do not refactor code you did not need to touch, do not add unrequested files or tests, do not run commands just to explore, and stop when the task is done.
2. **`UserPromptSubmit`.** When you press Enter on a prompt, Bounds sets the tool-call count for this session to 0. It keeps the `/bounds:off` state as it is.
3. **`PreToolUse`.** Before every tool call, Bounds runs this check:
   - If Bounds is off in the config or with `/bounds:off`, it does nothing and the call runs.
   - It checks the tool gates for the active profile (web search, web fetch, subagents, dangerous Bash, and the strict rules). A blocked call is denied with a reason. It does not use a cap slot.
   - It counts the call. Calls up to the cap run with no message. The next 3 calls run with a warning to Claude to finish the task. Calls after that are denied with a reason to stop and report.
4. The next prompt resets the count to 0 again.

In one line:

```text
your prompt -> count resets to 0 -> each tool call -> gate check -> step check -> run or block -> next prompt starts again
```

The step cap:

| Profile | Calls allowed | Calls allowed with a warning | First blocked call |
| --- | --- | --- | --- |
| Balanced | 25 | 26, 27, 28 | 29 |
| Strict | 12 | 13, 14, 15 | 16 |

- Blocked calls do not use a cap slot.
- The count goes back to 0 when you send the next prompt.
- The counter is stored per session in `~/.bounds/state/<session-id>.json` (`C:\Users\<YourName>\.bounds\state\` on Windows).
- If the state file is missing or broken, Bounds allows the call and does not count it (fail safe).
- Every block message starts with `Bounds:` so Claude and you can spot it.

**It counts tool calls, not tokens.** One `Read` call or one Bash call counts as one call, no matter how big the output is. A call with a very large output can still cost many tokens. Bounds does not measure or limit tokens.

## Requirements

- **Claude Code v2.1.339 or later.** Run `claude --version` to check, and `claude update` to update.
- **Node.js 18 or newer** on your PATH. Run `node --version` to check. Bounds hooks are one Node.js script and use no other packages. If `node` is missing, install the LTS version from <https://nodejs.org>, then open a new terminal.
- **Git** only for the GitHub marketplace install (Way A below). Claude Code uses Git to clone the repository. The download-and-unzip install (Way B) needs no Git.

Bounds uses no network and no account.

## Install

The plugin source is in the [`bounds/`](bounds/) folder of this repository. The repository root has a `.claude-plugin/marketplace.json` catalog that points to it. That lets Claude Code install the plugin straight from GitHub, or from a copy you download.

### Step 1: Install Claude Code (skip if you already have it)

#### Windows

1. Open **PowerShell**. Press the Windows key, type `PowerShell`, and press Enter.
2. Paste this command and press Enter:

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

   The installer shows little or no progress while it downloads. Wait for it to finish.
3. Close PowerShell, open a new PowerShell window, and check the version:

   ```powershell
   claude --version
   ```

   You should see a version number such as `2.1.358 (Claude Code)`. If it is below `2.1.339`, run `claude update`.
4. Start Claude Code once and sign in:

   ```powershell
   claude
   ```

   Follow the sign-in steps on screen, then type `/exit` to leave.

#### macOS

1. Open **Terminal** (press `Cmd + Space`, type `Terminal`, press Enter).
2. Paste this command and press Enter:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

3. Close Terminal, open a new Terminal window, and check the version:

   ```bash
   claude --version
   ```

   If it is below `2.1.339`, run `claude update`.
4. Start Claude Code once and sign in:

   ```bash
   claude
   ```

   Follow the sign-in steps on screen, then type `/exit` to leave.

#### Linux

1. Open a terminal.
2. Paste this command and press Enter:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

   Claude Code supports Ubuntu 20.04 or later, Debian 10 or later, and Alpine Linux 3.19 or later.
3. Close the terminal, open a new one, and check the version:

   ```bash
   claude --version
   ```

   If it is below `2.1.339`, run `claude update`.
4. Start Claude Code once and sign in:

   ```bash
   claude
   ```

   Follow the sign-in steps on screen, then type `/exit` to leave.

If the terminal says `claude` is not recognized or not found, close the window, open a new one, and try again. If it still fails, restart the computer.

### Step 2: Install Node.js 18 or newer (needed by the Bounds hooks)

If `node --version` already shows `v18` or higher, skip this step.

**Windows (PowerShell):**

```powershell
winget install OpenJS.NodeJS.LTS
```

Close and reopen PowerShell after the install. You can also use the LTS installer from <https://nodejs.org>.
Check it:

```powershell
node --version
```

**macOS (Terminal):**

```bash
brew install node
```

You can also use the LTS installer from <https://nodejs.org>.
Check it:

```bash
node --version
```

**Linux (terminal):**

Install Node.js 18 or newer from <https://nodejs.org> or your package manager. For example, on Ubuntu or Debian:

```bash
sudo apt install nodejs
```

Then check the version:

```bash
node --version
```

If the version is below 18, install the LTS version from <https://nodejs.org> instead.

### Step 3: Install Bounds

Use **one** of the two ways below.

#### Way A: Install from GitHub (needs Git)

Run these commands in PowerShell (Windows) or in your terminal (macOS and Linux):

```bash
claude plugin marketplace add 4misbah3/bounds
claude plugin install bounds@bounds
claude plugin list
```

- `marketplace add 4misbah3/bounds` clones the public repository and reads its catalog at `.claude-plugin/marketplace.json`.
- `install bounds@bounds` installs the plugin named `bounds` from the catalog named `bounds`.
- `list` should show `bounds@bounds`, version `1.0.0`, and `Status: enabled`.
- If Claude Code asks for a scope, pick **User**. That turns Bounds on for all your projects.

If `git` is missing, use Way B instead.

#### Way B: Download, unzip and install from a folder (no Git)

The repository has `bounds.zip`. It unzips to a folder named `bounds-marketplace` with a ready catalog.

**Windows (PowerShell):**

```powershell
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/4misbah3/bounds/main/bounds.zip" -OutFile "$env:USERPROFILE\Downloads\bounds.zip"
Expand-Archive -Path "$env:USERPROFILE\Downloads\bounds.zip" -DestinationPath "$env:USERPROFILE" -Force
cd "$env:USERPROFILE\bounds-marketplace"
claude plugin marketplace add "$PWD"
claude plugin install bounds@bounds
claude plugin list
```

**macOS and Linux (terminal):**

```bash
curl -fsSL -o ~/Downloads/bounds.zip https://raw.githubusercontent.com/4misbah3/bounds/main/bounds.zip
unzip -o ~/Downloads/bounds.zip -d ~
cd ~/bounds-marketplace
claude plugin marketplace add "$PWD"
claude plugin install bounds@bounds
claude plugin list
```

If `unzip` is not installed on Linux, install it with your package manager (for example `sudo apt install unzip`), or unzip the file with your file manager.

**With the mouse (any system):** open <https://github.com/4misbah3/bounds>, select **Code > Download ZIP**, and extract it. The extracted folder is named `bounds-main` and holds `.claude-plugin/`, `bounds/`, `tests/`, `bounds.zip`, and `README.md`. Windows: right-click the zip, select **Extract All...**, set the destination to `C:\Users\<YourName>`, then run:

```powershell
cd "$env:USERPROFILE\bounds-main"
claude plugin marketplace add "$PWD"
claude plugin install bounds@bounds
claude plugin list
```

macOS and Linux:

```bash
cd ~/bounds-main
claude plugin marketplace add "$PWD"
claude plugin install bounds@bounds
claude plugin list
```

Run the marketplace command in the folder that holds `.claude-plugin` (for example `bounds-marketplace` or `bounds-main`), not inside the inner `bounds` plugin folder.
Do not move or delete the extracted folder after you install from it. The catalog points to it. If you move it, remove the catalog and add it again from the new path.

### Step 4: Reload and confirm

The plugin is loaded when you start a new Claude Code session.
To reload without restarting, open Claude Code in any project and run:

```text
/reload-plugins
```

Then check:

1. In Claude Code, run `/plugin` and open the **Installed** tab. You should see **bounds**.
2. From PowerShell or a terminal, run:

   ```bash
   claude plugin list
   ```

   You should see `bounds@bounds`, version `1.0.0`, and `Status: enabled`.
3. In Claude Code, type `/` and look for `/bounds:off`, `/bounds:on`, and `/bounds:config` in the list. If `/bounds:off` shows up, the plugin is loaded.
4. Run `/bounds:config` in Claude Code. It shows the config path and the current profile (`balanced`).

### Step 5: Try it

Start Claude Code in any project:

```bash
claude
```

Ask for something that needs the web, for example:

```text
Search the web for the latest Node.js release notes and summarize them.
```

Bounds denies `WebSearch`. Claude sees a line that starts with `Bounds:` and should continue without the web, or tell you what was blocked.
Now type `/bounds:off` and ask again. The search runs. Type `/bounds:on` to turn Bounds back on.

## Config options

The config file is optional. It lives at:

- **Windows:** `C:\Users\<YourName>\.bounds\config.json`
- **macOS and Linux:** `~/.bounds/config.json`

If the file is missing or is not valid JSON, Bounds uses the defaults and the session keeps working.

Full config with the defaults:

```json
{
  "enabled": true,
  "profile": "balanced",
  "maxToolCalls": null,
  "graceCalls": 3
}
```

| Key | Type | Default | What it does |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Set to `false` to turn all Bounds hooks off until you set it back to `true`. |
| `profile` | string | `"balanced"` | `"balanced"` or `"strict"`. Any other value means `"balanced"`. |
| `maxToolCalls` | number or `null` | `null` | Tool calls allowed per prompt. `null` uses the profile value: 25 for balanced, 12 for strict. A positive whole number overrides both profiles. |
| `graceCalls` | number | `3` | Extra calls allowed with a warning after the cap, before Bounds blocks. `0` means no warning calls. |

Changes work on the next tool call. You do not need to restart Claude Code.

**Windows (PowerShell):**

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.bounds" | Out-Null
notepad "$env:USERPROFILE\.bounds\config.json"
```

In Notepad, set **Save as type** to **All Files** so the name does not become `config.json.txt`.

**macOS and Linux:**

```bash
mkdir -p ~/.bounds
nano ~/.bounds/config.json
```

In `nano`, paste the JSON, press `Ctrl + O`, press Enter to save, and press `Ctrl + X` to exit.

Example: to use strict mode with a cap of 15 calls and 2 warning calls:

```json
{
  "enabled": true,
  "profile": "strict",
  "maxToolCalls": 15,
  "graceCalls": 2
}
```

## Limits and design notes

- **Not a security sandbox.** The Bash checks read the text of the command. Unusual shell tricks can get around a command pattern. Examples: building a command from variables, putting it in a script or alias, using a different tool, or using quoting that hides the words. Bounds blocks common dangerous and wasteful patterns. It cuts extra work. Do not use it as your only protection against a harmful command.
- **It counts tool calls, not tokens.** One tool call can return a very large output. Bounds limits the number of calls, not the size of the output or the token cost.
- **No built-in per-prompt cap in Claude Code.** Bounds adds the cap with `PreToolUse` (count and block) and `UserPromptSubmit` (reset). `UserPromptSubmit` also fires on turns that Claude Code starts on its own, so those turns also start from 0.
- **Shared session ids.** If two sessions use the same session id (rare), they share one counter.
- **Minimal-work rules are guidance.** The `SessionStart` rules and the skill are text for Claude to follow. The gates and the step cap are enforced by hooks.
- **Fail safe.** Every hook catches its own errors. Bounds does not set `onFailure: "block"`, so a failed hook never blocks a tool. A missing or broken config means the defaults. A missing or broken state file means the call is allowed and not counted.
- **Version tested.** Bounds was built for Claude Code v2.1.339 and later, using the official plugin, hooks, and skills API. Live loading was not tested with Claude Code (see the end of this file).

## Troubleshooting

**Bounds does not block anything.**

Check these in order:

1. Run `claude --version`. Bounds needs v2.1.339 or later. Run `claude update` if it is older.
2. Run `claude plugin list` and check that `bounds@bounds` is enabled. In Claude Code, run `/plugin` and check the **Installed** tab.
3. Run `node --version`. It must show v18 or higher. If `node` is missing, install it (Step 2) and open a new terminal or start a new Claude Code session.
4. Run `/bounds:config` in Claude Code. It shows the profile. If Bounds is off for this session, type `/bounds:on`.
5. Check the config file at `C:\Users\<YourName>\.bounds\config.json` (Windows) or `~/.bounds/config.json` (macOS and Linux). Make sure `"enabled"` is `true` and the JSON is valid.
6. Check that hooks are not turned off in your Claude Code settings. Also check that you did not start Claude Code with `--safe-mode` or `--bare`. Some organization-managed setups also turn hooks off.
7. After a tool call, check that the state file exists in `~/.bounds/state/` (Windows: `C:\Users\<YourName>\.bounds\state\`). If it is missing or broken, Bounds allows calls without counting them.

**`/bounds:off` shows a Node error, or does nothing.**

`/bounds:off` and `/bounds:on` run `node`. Install Node.js 18 or newer, open a new terminal, and start a new Claude Code session.

**`claude` is not recognized or not found.**

Open a new terminal window. If that does not help, restart the computer so the PATH updates.

**`4misbah3/bounds` cannot be added as a marketplace.**

Way A needs Git. Check with `git --version`. If Git is missing, install it from <https://git-scm.com/downloads> or use Way B (download and unzip).
If you added the catalog before but the downloaded folder moved, remove the catalog with `claude plugin marketplace remove bounds` and add it again from the new path.

**`/bounds:off` or `/bounds:config` does not appear.**

Run `claude plugin list` and check that `bounds@bounds` is enabled. In Claude Code, run `/plugin` and check the **Installed** tab. If you added the catalog from a folder that you later moved, remove and re-add it:

```bash
claude plugin marketplace remove bounds
claude plugin marketplace add "<path-to-bounds-marketplace-or-bounds-main>"
claude plugin install bounds@bounds
```

**The folder inside a download has a different path.**

`bounds.zip` extracts to a folder named `bounds-marketplace`. A **Code > Download ZIP** from GitHub extracts to a folder named `bounds-main`. Both are marketplace roots and both contain `.claude-plugin/marketplace.json`. Run `claude plugin marketplace add` in that folder, not in the inner `bounds` plugin folder.

**I edited the config but Bounds ignores it.**

Check the path: `C:\Users\<YourName>\.bounds\config.json` on Windows, `~/.bounds/config.json` on macOS and Linux. In Notepad, make sure the file is named `config.json`, not `config.json.txt`. Check that the JSON is valid (quotes and commas matter). Check the key names: `enabled`, `profile`, `maxToolCalls`, `graceCalls`. If the JSON is broken, Bounds falls back to the defaults. Changes apply on the next tool call.

**A command was blocked in strict mode that I expected to run.**

Strict blocks all `git push` commands and package installs such as `npm install`, `npm i`, `npm ci`, `yarn add`, `pnpm install`, `pip install`, `python -m pip install`, `cargo install`, and `cargo add`. It also blocks edits outside the project folder. Use `/bounds:off` for the task, or set `"profile": "balanced"` in the config. Normal commands such as `npm run build`, `npm test`, `git status`, `git diff`, `git add`, and `git commit` still run.

**Bounds is on again after I restarted Claude Code.**

`/bounds:off` lasts for one session only. A new session starts with Bounds on. To keep Bounds off, set `"enabled": false` in the config file.

**The agent keeps asking me to allow a blocked tool.**

That is expected. A blocked tool returns a line that starts with `Bounds:`. Claude should ask you to allow it or continue without it. Run `/bounds:off` to allow the tool for this session, then `/bounds:on` when the task is done.

## Uninstall

First uninstall the plugin and remove the catalog (PowerShell or terminal):

```bash
claude plugin uninstall bounds@bounds
claude plugin marketplace remove bounds
```

Inside Claude Code, you can run:

```text
/plugin uninstall bounds@bounds
/plugin marketplace remove bounds
```

If you used Way B (download and unzip), you can now delete the `bounds-marketplace` or `bounds-main` folder.

Optional: remove the config and state files.

**Windows (PowerShell):**

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.bounds" -ErrorAction SilentlyContinue
```

**macOS and Linux:**

```bash
rm -rf ~/.bounds
```

After uninstalling, start a new Claude Code session or run `/reload-plugins`.

## Repository layout

```text
.
├── .claude-plugin/
│   └── marketplace.json     GitHub catalog (plugin "bounds" from ./bounds)
├── bounds/                  plugin source
│   ├── .claude-plugin/
│   │   └── plugin.json      plugin manifest (name, version, description, license)
│   ├── hooks/
│   │   └── hooks.json       SessionStart, UserPromptSubmit, PreToolUse
│   ├── scripts/
│   │   └── bounds.js        gates, step cap, off/on logic (Node.js, no deps)
│   └── skills/
│       ├── minimal-work/SKILL.md  minimal-work rules
│       ├── off/SKILL.md           /bounds:off
│       ├── on/SKILL.md            /bounds:on
│       └── bounds-config/SKILL.md /bounds:config
├── tests/
│   └── bounds.test.js       26 tests, no network
├── bounds.zip               download-and-unzip copy (bounds-marketplace/ folder)
└── README.md                this guide
```

## Tests

Run the test suite from the repository root:

```bash
node --test tests/bounds.test.js
```

On Windows PowerShell:

```powershell
node --test tests\bounds.test.js
```

You should see **26 passing tests** and **0 failures**. The suite has no network calls and needs no npm packages. It checks the balanced and strict gates, the 25-call and 12-call caps with 3 warnings, the reset on each prompt, separate session counters, the config overrides and broken-config fallback, `/bounds:off` and `/bounds:on`, the session-start rules, fail-safe behavior, and the manifest, hooks, and marketplace JSON files.

## Checks done and what was not tested

- `node --test tests/bounds.test.js`: **26 passed, 0 failed** (on a Linux machine with Node.js v24.22.1).
- After the push, the repository was downloaded again and the tests were rerun: **26 passed, 0 failed**. The downloaded files match the local copies, including `bounds.zip`.
- **Not tested:** `claude plugin marketplace add 4misbah3/bounds`, `claude plugin install bounds@bounds`, `claude plugin validate`, a signed-in Claude Code session, and the steps on a real Windows or macOS machine. Claude Code was not installed on the build machine. The hook wiring and install commands follow the official Claude Code plugin, hooks, and install docs, checked on 2026-12-27 and 2026-12-28.

Sources for the Claude Code behavior used here: <https://code.claude.com/docs/en/plugins/create>, <https://code.claude.com/docs/en/plugins/install>, <https://code.claude.com/docs/en/hooks>, <https://code.claude.com/docs/en/setup>.
