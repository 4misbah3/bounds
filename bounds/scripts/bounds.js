#!/usr/bin/env node
'use strict';

/*
 * Bounds hook script for Claude Code.
 *
 * One script handles three hooks (selected by hook_event_name on stdin):
 *   SessionStart     -> adds the minimal-work rule block to the context
 *   UserPromptSubmit -> resets the step count for the session
 *   PreToolUse       -> tool gates, then the per-prompt step cap
 *
 * It also handles two small control commands for the /bounds:off and /bounds:on skills:
 *   node bounds.js off <session_id>
 *   node bounds.js on  <session_id>
 *
 * No dependencies. Node.js 18 or newer. Every error is swallowed so a broken
 * hook never blocks or breaks the session (fail safe).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_CONFIG = {
  enabled: true,
  profile: 'balanced',
  maxToolCalls: null,
  graceCalls: 3
};

const PROFILE_CAPS = { balanced: 25, strict: 12 };
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SUBAGENT_TOOLS = new Set(['Task', 'Agent']);

// ---------------------------------------------------------------- paths

function boundsHome() {
  return process.env.BOUNDS_HOME || path.join(os.homedir(), '.bounds');
}

function configPath() {
  return process.env.BOUNDS_CONFIG || path.join(boundsHome(), 'config.json');
}

function safeName(sessionId) {
  const s = String(sessionId || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
  return s || 'unknown';
}

function statePathFor(sessionId) {
  return path.join(boundsHome(), 'state', safeName(sessionId) + '.json');
}

// ---------------------------------------------------------------- config

function loadConfig() {
  const cfg = { ...DEFAULT_CONFIG };
  let raw;
  try {
    raw = fs.readFileSync(configPath(), 'utf8');
  } catch (e) {
    return cfg; // missing config: defaults
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return cfg; // broken config: defaults
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return cfg;
  if (data.enabled === false) cfg.enabled = false;
  if (data.profile === 'balanced' || data.profile === 'strict') cfg.profile = data.profile;
  if (Number.isInteger(data.maxToolCalls) && data.maxToolCalls > 0) cfg.maxToolCalls = data.maxToolCalls;
  if (Number.isInteger(data.graceCalls) && data.graceCalls >= 0) cfg.graceCalls = data.graceCalls;
  return cfg;
}

function capFor(config) {
  if (Number.isInteger(config.maxToolCalls) && config.maxToolCalls > 0) return config.maxToolCalls;
  return PROFILE_CAPS[config.profile] || PROFILE_CAPS.balanced;
}

// ---------------------------------------------------------------- state

function readState(sessionId) {
  try {
    const raw = fs.readFileSync(statePathFor(sessionId), 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return { ok: false };
    if (!Number.isInteger(data.count) || data.count < 0) return { ok: false };
    return { ok: true, count: data.count, paused: data.paused === true };
  } catch (e) {
    return { ok: false }; // missing or broken state: caller allows the call
  }
}

function writeState(sessionId, state) {
  try {
    const file = statePathFor(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        sessionId: String(sessionId || 'unknown'),
        count: state.count,
        paused: state.paused === true,
        updatedAt: new Date().toISOString()
      })
    );
    fs.renameSync(tmp, file);
  } catch (e) {
    // ignore: a state write failure must not break the session
  }
}

// ---------------------------------------------------------------- path helpers

function compareForm(p) {
  let s = path.resolve(p);
  if (process.platform === 'win32') s = s.toLowerCase();
  return s;
}

// True when target is inside root or equal to root. Missing info returns true (fail safe).
function isInside(root, target, cwd) {
  if (!root || !target) return true;
  try {
    const absTarget = path.isAbsolute(target) ? target : path.resolve(cwd || root, target);
    const r = compareForm(root);
    const t = compareForm(absTarget);
    if (r === t) return true;
    const rel = path.relative(r, t);
    return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  } catch (e) {
    return true;
  }
}

// ---------------------------------------------------------------- Bash checks

function splitSegments(cmd) {
  return String(cmd)
    .split(/&&|\|\||[;|\n\r]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function tokenize(seg) {
  const out = [];
  const re = /"[^"]*"|'[^']*'|[^\s]+/g;
  let m;
  while ((m = re.exec(seg))) {
    let t = m[0];
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      t = t.slice(1, -1);
    }
    out.push(t);
  }
  return out;
}

function baseName(tok) {
  return String(tok || '')
    .replace(/^.*[\\/]/, '')
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, '');
}

function commandWords(seg) {
  const tokens = tokenize(seg);
  let i = 0;
  while (
    i < tokens.length &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || /^(sudo|command|env|time|nohup|&)$/i.test(tokens[i]))
  ) {
    i++;
  }
  return tokens.slice(i);
}

// Returns the delete targets when the segment is a recursive + force delete, else null.
function deleteTargets(seg) {
  const tokens = commandWords(seg);
  if (!tokens.length) return null;
  const head = baseName(tokens[0]);
  const rest = tokens.slice(1);

  if (head === 'rm') {
    let recursive = false;
    let force = false;
    const targets = [];
    for (const t of rest) {
      if (t === '--') continue;
      if (t.startsWith('--')) {
        if (t === '--recursive') recursive = true;
        if (t === '--force') force = true;
        continue;
      }
      if (t.startsWith('-') && t.length > 1) {
        if (/[rR]/.test(t)) recursive = true;
        if (/f/.test(t)) force = true;
        continue;
      }
      targets.push(t);
    }
    return recursive && force ? targets : null;
  }

  // PowerShell / cmd forms
  if (/^(remove-item|ri|rmdir|rd)$/.test(head)) {
    let recursive = false;
    let force = false;
    const targets = [];
    for (const t of rest) {
      const lt = t.toLowerCase();
      if (lt === '-recurse' || lt === '/s') {
        recursive = true;
        continue;
      }
      if (lt === '-force' || lt === '/q') {
        force = true;
        continue;
      }
      if (lt.startsWith('-') || lt.startsWith('/')) continue;
      targets.push(t);
    }
    return recursive && force ? targets : null;
  }

  return null;
}

function isDangerousTarget(rawTarget, ctx) {
  if (!rawTarget) return false;
  const home = ctx.home;
  let t = String(rawTarget).trim();
  if (!t) return false;

  // Expand home shortcuts used by shells.
  if (home) {
    t = t.replace(/^~(?=$|[\\/])/, home);
    t = t.replace(/^\$\{?HOME\}?(?=$|[\\/])/, home);
    t = t.replace(/^%USERPROFILE%(?=$|[\\/])/i, home);
  }

  // For wildcards, test the base folder they start in.
  let base = t;
  const wc = base.search(/[*?]/);
  if (wc !== -1) base = base.slice(0, wc);
  if (base === '') base = '.';

  let targetAbs;
  try {
    targetAbs = path.resolve(ctx.cwd, base);
  } catch (e) {
    return false;
  }

  // Drive root or filesystem root: "/" or "C:\\"
  const root = path.parse(targetAbs).root;
  if (targetAbs === root) return true;

  // The target is the project folder or a folder that contains it.
  if (ctx.projectDir && isInside(targetAbs, ctx.projectDir)) return true;

  // The target is the home folder or a folder that contains it.
  if (home && isInside(targetAbs, home)) return true;

  return false;
}

function isDangerousDelete(cmd, ctx) {
  for (const seg of splitSegments(cmd)) {
    const targets = deleteTargets(seg);
    if (!targets) continue;
    if (targets.some((t) => isDangerousTarget(t, ctx))) return true;
  }
  return false;
}

function gitPushArgs(seg) {
  const tokens = commandWords(seg);
  for (let i = 0; i < tokens.length; i++) {
    if (baseName(tokens[i]) !== 'git') continue;
    let j = i + 1;
    while (j < tokens.length && tokens[j].startsWith('-')) {
      if (tokens[j] === '-C' || tokens[j] === '-c' || tokens[j] === '--git-dir' || tokens[j] === '--work-tree') j += 2;
      else j++;
    }
    if (j < tokens.length && tokens[j].toLowerCase() === 'push') {
      return tokens.slice(j + 1);
    }
  }
  return null;
}

function isGitPush(cmd) {
  return splitSegments(cmd).some((seg) => gitPushArgs(seg) !== null);
}

function isForcePush(cmd) {
  return splitSegments(cmd).some((seg) => {
    const args = gitPushArgs(seg);
    if (!args) return false;
    return args.some(
      (a) =>
        a === '-f' ||
        a === '--force' ||
        a.startsWith('--force-with-lease') ||
        a === '--force-if-includes' ||
        /^-[A-Za-z]*f[A-Za-z]*$/.test(a)
    );
  });
}

const DOWNLOADER_RE = /\b(curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer)\b/i;
const SHELL_RE = /(^|[|;&\s])(sh|bash|zsh|dash|ksh|powershell|pwsh|cmd|iex|Invoke-Expression|python|python3|node|perl|ruby)(\s|$|[|;&])/i;

function isDownloadPipeToShell(cmd) {
  const text = String(cmd);
  if (!DOWNLOADER_RE.test(text)) return false;

  // curl ... | sh, wget -O- ... | sudo bash, iwr ... | iex
  const stages = text.split('|');
  let seenDownloader = false;
  for (const stage of stages) {
    if (seenDownloader && SHELL_RE.test(stage)) return true;
    if (DOWNLOADER_RE.test(stage)) seenDownloader = true;
  }

  // sh <(curl ...) and Invoke-Expression (New-Object Net.WebClient).DownloadString(...)
  if (/\b(sh|bash|zsh|powershell|pwsh)\b[^\n]*<\s*\(\s*(curl|wget|iwr|Invoke-WebRequest)\b/i.test(text)) return true;
  if (/\b(iex|Invoke-Expression)\b[^\n]*\b(iwr|Invoke-WebRequest|curl|wget|DownloadString)\b/i.test(text)) return true;

  return false;
}

function isPackageInstall(cmd) {
  for (const seg of splitSegments(cmd)) {
    const w = commandWords(seg);
    if (!w.length) continue;
    const head = baseName(w[0]);
    const second = (w[1] || '').toLowerCase();
    const third = (w[2] || '').toLowerCase();
    const fourth = (w[3] || '').toLowerCase();

    if (['npm', 'pnpm', 'yarn', 'bun'].includes(head) && ['install', 'i', 'ci', 'add', 'update'].includes(second)) return true;
    if ((head === 'pip' || head === 'pip3') && second === 'install') return true;
    if (['python', 'python3', 'py'].includes(head) && second === '-m' && third === 'pip' && fourth === 'install') return true;
    if (head === 'cargo' && (second === 'install' || second === 'add')) return true;
  }
  return false;
}

// ---------------------------------------------------------------- gates

function evaluateGate({ config, tool, toolInput, cwd, projectDir, home }) {
  const profile = config.profile;

  if (tool === 'WebSearch') {
    return `Bounds: web search is blocked in ${profile} mode. Ask the user to allow it for this task (they can run /bounds:off or change the Bounds config), or continue without the web.`;
  }
  if (tool === 'WebFetch') {
    return `Bounds: fetching web pages is blocked in ${profile} mode. Ask the user to allow it for this task (they can run /bounds:off or change the Bounds config), or continue without the web.`;
  }
  if (SUBAGENT_TOOLS.has(tool)) {
    return `Bounds: launching subagents (${tool}) is blocked in ${profile} mode because each subagent costs extra calls and tokens. Do the work directly, or tell the user why a subagent is needed.`;
  }

  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(toolInput.command || '');
    if (!cmd.trim()) return null;

    if (profile === 'strict' && isGitPush(cmd)) {
      return 'Bounds: git push is blocked in strict mode. Commit locally and tell the user to push, or ask the user to allow it.';
    }
    if (isForcePush(cmd)) {
      return 'Bounds: git push --force is always blocked by Bounds because it can overwrite remote history. Ask the user to run it.';
    }
    if (isDangerousDelete(cmd, { cwd, projectDir, home })) {
      return 'Bounds: recursive delete of the project folder, the home folder, or a drive root is always blocked by Bounds. Delete only the specific files you need to remove.';
    }
    if (isDownloadPipeToShell(cmd)) {
      return 'Bounds: piping a download into a shell is always blocked by Bounds. Download the file, read it, and run it only if the user agrees.';
    }
    if (profile === 'strict' && isPackageInstall(cmd)) {
      return 'Bounds: package installs (npm, pip, cargo) are blocked in strict mode. Ask the user for permission to install, or use the packages already installed.';
    }
  }

  if (profile === 'strict' && EDIT_TOOLS.has(tool)) {
    const p = toolInput.file_path || toolInput.notebook_path || toolInput.path;
    if (p && !isInside(projectDir, p, cwd)) {
      return `Bounds: edits outside the project folder are blocked in strict mode (${p}). Edit files only inside ${projectDir}.`;
    }
  }

  return null;
}

// ---------------------------------------------------------------- event handlers

function deny(reason) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason
    }
  };
}

function addContext(text) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: text
    }
  };
}

function handlePreToolUse(input) {
  const config = loadConfig();
  if (!config.enabled) return null;

  const sessionId = input.session_id || 'unknown';
  const state = readState(sessionId);
  if (state.ok && state.paused) return null; // /bounds:off for this session

  const tool = String(input.tool_name || '');
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const cwd = input.cwd || projectDir;

  const blocked = evaluateGate({
    config,
    tool,
    toolInput,
    cwd,
    projectDir,
    home: os.homedir()
  });
  if (blocked) return deny(blocked);

  // Step cap. Missing or broken state: allow the call (fail safe).
  if (!state.ok) return null;

  const cap = capFor(config);
  const grace = config.graceCalls;
  const next = state.count + 1;

  if (next <= cap) {
    writeState(sessionId, { count: next, paused: false });
    return null; // no output: the normal permission flow applies
  }

  if (next <= cap + grace) {
    writeState(sessionId, { count: next, paused: false });
    return addContext(
      `Bounds: step cap of ${cap} tool calls reached for this prompt. Wrap-up call ${next - cap} of ${grace} is allowed. Do not start new work. Finish the task with what you already have and report the result.`
    );
  }

  return deny(
    `Bounds: step cap reached for this prompt (${cap} calls plus ${grace} wrap-up calls). Stop now. Do not call more tools. Report the result to the user with what you already have.`
  );
}

function handleUserPromptSubmit(input) {
  const sessionId = input.session_id || 'unknown';
  const prev = readState(sessionId);
  // New prompt: count starts at 0. The off switch stays as it is for this session.
  writeState(sessionId, { count: 0, paused: prev.ok ? prev.paused : false });
  return null;
}

function buildRules(config) {
  const cap = capFor(config);
  return [
    'Bounds rules for this session (follow them, but never skip something the user explicitly asked for):',
    '1. Do the smallest change that satisfies the request.',
    '2. Do not refactor, rename, or reformat code you did not need to touch.',
    '3. Do not add extra files, docs, comments, or tests unless the user asked.',
    '4. Do not run commands just to explore when a clear path exists.',
    '5. Do not open files that are unrelated to the task.',
    '6. Stop as soon as the task is complete. Then report the result.',
    `7. Bounds is on (profile: ${config.profile}, step cap: ${cap} tool calls per prompt plus ${config.graceCalls} wrap-up calls). Blocked tools return a line that starts with "Bounds:". If the task truly needs a blocked tool, tell the user what was blocked and ask them to allow it.`
  ].join('\n');
}

function handleSessionStart() {
  const config = loadConfig();
  if (!config.enabled) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: buildRules(config)
    }
  };
}

// ---------------------------------------------------------------- off / on

function handleSwitch(action, sessionId) {
  const sid = sessionId || 'unknown';
  const prev = readState(sid);
  let count = prev.ok ? prev.count : 0;
  let paused = prev.ok ? prev.paused : false;

  if (action === 'off') {
    paused = true;
  } else if (action === 'on') {
    paused = false;
    count = 0;
  }
  writeState(sid, { count, paused });

  if (action === 'off') {
    process.stdout.write('Bounds is off for this session. Tools are not blocked and calls are not counted. Run /bounds:on to turn it back on.\n');
  } else {
    process.stdout.write('Bounds is on for this session. The step count starts again from zero.\n');
  }
}

// ---------------------------------------------------------------- main

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (e) {
    return '';
  }
}

function main() {
  const arg = process.argv[2];
  if (arg === 'off' || arg === 'on') {
    handleSwitch(arg, process.argv[3]);
    return;
  }

  let input = {};
  try {
    const raw = readStdin();
    if (raw && raw.trim()) input = JSON.parse(raw);
  } catch (e) {
    return; // unreadable input: no output, action proceeds
  }
  if (!input || typeof input !== 'object') return;

  let out = null;
  if (input.hook_event_name === 'PreToolUse') out = handlePreToolUse(input);
  else if (input.hook_event_name === 'UserPromptSubmit') out = handleUserPromptSubmit(input);
  else if (input.hook_event_name === 'SessionStart') out = handleSessionStart(input);

  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    // Fail safe: print nothing and exit 0 so the tool call proceeds unchanged.
  }
}

module.exports = {
  DEFAULT_CONFIG,
  PROFILE_CAPS,
  loadConfig,
  capFor,
  buildRules,
  evaluateGate,
  isInside,
  isDangerousDelete,
  isGitPush,
  isForcePush,
  isDownloadPipeToShell,
  isPackageInstall
};
