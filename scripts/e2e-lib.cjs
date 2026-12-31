// Shared helpers for the end-to-end scripts: launch the built Electron app and drive it over the Chrome DevTools Protocol.
const { spawn, execSync } = require('node:child_process')

// The e2e suites test the BUILT app (out/). A shell started from SessionDeck's own dev terminal carries
// ELECTRON_RENDERER_URL (electron-vite dev), which makes the app load the dev server's renderer instead: every
// test would silently run someone else's live code. Dropped for every app this process starts.
delete process.env.ELECTRON_RENDERER_URL
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '..')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const strip = (s) => s.replace(/\x1b\[[0-9;?<>]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '')

async function waitFor(fn, timeoutMs, stepMs = 500) {
  const end = Date.now() + timeoutMs
  for (;;) {
    try { const v = await fn(); if (v) return v } catch { /* retry until the deadline */ }
    if (Date.now() > end) return null
    await sleep(stepMs)
  }
}

function makeChecker() {
  const results = []
  return {
    check(name, ok, detail = '') { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`) },
    summary() { const failed = results.filter((r) => !r).length; console.log(`\n${results.length - failed}/${results.length} checks passed`); return failed }
  }
}

/**
 * Launch the built app with an isolated user-data dir. By default it runs the dev build from out/ through the
 * local Electron binary; pass `exePath` to launch a packaged executable instead (e.g. release/win-unpacked/SessionDeck.exe).
 * `extraArgs` are extra Chromium/Electron switches (e.g. to imitate a PC without a GPU).
 * Returns { evaluate, send, kill, userData, pid }.
 */
/** The local Electron binary for this system (electron.exe, the macOS app bundle, or the Linux binary). */
function electronBinary() {
  if (process.platform === 'win32') return path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  const mac = path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  return fs.existsSync(mac) ? mac : require('electron')
}

/** Stops a launched app: taskkill /T on Windows, SIGKILL elsewhere (the app's own pty children die with their pty). */
function killApp(pid) {
  try {
    if (process.platform === 'win32') execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' })
    else process.kill(pid, 'SIGKILL')
  } catch { /* already gone */ }
}

async function launchApp({ port, userData, exePath, extraArgs = [], startBrief = false } = {}) {
  const debugPort = port ?? 9340
  const dataDir = userData ?? fs.mkdtempSync(path.join(os.tmpdir(), 'sessiondeck-e2e-'))
  const electron = exePath ?? electronBinary()
  // A stale app on this port would make the new run attach to the wrong window (and mix two suites' state).
  try {
    await fetch(`http://127.0.0.1:${debugPort}/json`, { signal: AbortSignal.timeout(3000) })
    throw new Error(`CDP port ${debugPort} is already in use: a previous e2e run is still holding it`)
  } catch (error) {
    if (String(error instanceof Error ? error.message : error).includes('already in use')) throw error
    // A listener that accepts but never answers (timeout) also blocks the port: fail now instead of hanging for minutes.
    if (error && error.name === 'TimeoutError') throw new Error(`CDP port ${debugPort} is held by a process that does not answer; use another port`)
  }
  const log = fs.openSync(path.join(dataDir, `app-${Date.now()}.log`), 'w')
  const args = exePath
    ? [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${dataDir}`, ...extraArgs]
    : [ROOT, `--remote-debugging-port=${debugPort}`, `--user-data-dir=${dataDir}`, ...extraArgs]
  // D151 (#18): the morning brief would open by itself over a suite's seeded history; only e2e-morning-brief wants it.
  const env = { ...process.env, SESSIONDECK_E2E_NO_START_BRIEF: startBrief ? '' : '1' }
  const app = spawn(electron, args, { stdio: ['ignore', log, log], cwd: exePath ? path.dirname(exePath) : ROOT, env })
  const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json`, { signal: AbortSignal.timeout(3000) })).json()).find((t) => t.type === 'page' && !t.url.startsWith('devtools')) ?? null, 30000)
  if (!target) {
    let tail = ''
    try { tail = fs.readFileSync(path.join(dataDir, fs.readdirSync(dataDir).filter((f) => f.startsWith('app-')).sort().pop()), 'utf8').slice(-600) } catch { /* no log */ }
    throw new Error('no CDP page target; app log tail: ' + tail)
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('ws error')) })
  let counter = 0
  const pending = new Map()
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id).resolve(d); pending.delete(d.id) } }
  // A call whose socket closes (or that never answers) used to wait forever and hang the whole run (e.g. quitApp over the socket it kills).
  ws.onclose = () => { for (const p of pending.values()) p.reject(new Error('CDP socket closed')); pending.clear() }
  const CALL_DEADLINE_MS = 5 * 60 * 1000
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const i = ++counter
    const timer = setTimeout(() => { pending.delete(i); reject(new Error('CDP call timed out: ' + method)) }, CALL_DEADLINE_MS)
    pending.set(i, { resolve: (d) => { clearTimeout(timer); resolve(d) }, reject: (e) => { clearTimeout(timer); reject(e) } })
    try { ws.send(JSON.stringify({ id: i, method, params })) } catch (e) { clearTimeout(timer); pending.delete(i); reject(e) }
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval failed')
    return r.result.result.value
  }
  const kill = () => {
    try {
      ws.close()
    } catch {
      /* already closed */
    }
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: 'ignore' })
      } else {
        try {
          process.kill(-app.pid, 'SIGKILL')
        } catch {
          process.kill(app.pid, 'SIGKILL')
        }
      }
    } catch {
      /* already gone */
    }
  }
  // A suite that exits early (process.exit, an uncaught error) must not leave its app running and holding the port.
  process.once('exit', kill)
  await waitFor(() => evaluate('typeof window.api.getStore === "function"'), 15000)
  return { evaluate, send, kill, userData: dataDir, logFile: log, pid: app.pid }
}

/**
 * Stops a possibly running OpenCode background service ("opencode service stop"). SessionDeck injects its plugin
 * environment per process: a service spawned by foreign callers never sees it, so any `opencode` run that attaches
 * to a stale service silently skips the plugins. The e2e suites neutralize the service first, so `opencode run`
 * children spawned in this test run cold-start their own service and inherit this run's environment. Best effort:
 * if OpenCode is not installed the suites would fail anyway.
 */
function stopOpencodeService() {
  try {
    execSync('opencode service stop', { stdio: 'ignore' })
  } catch { /* nothing running or opencode missing */ }
}

/**
 * D151: a fake CLI first on PATH. Windows gets `<name>.cmd`, macOS/Linux an executable `<name>` shell script; both
 * run `<script>` (next to the shim) with this process's Node and pass every argument through.
 */
function writeShim(dir, name, script) {
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo off\r\nnode "%~dp0${script}" %*\r\n`)
    return
  }
  const file = path.join(dir, name)
  fs.writeFileSync(file, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$(dirname "$0")/${script}" "$@"\n`)
  fs.chmodSync(file, 0o755)
}

/** CDP modifier for "add to the selection" clicks: Ctrl on Windows/Linux, Cmd on macOS (Ctrl+click is a right click there). */
const SELECT_MOD = process.platform === 'darwin' ? 4 : 2
/** D151 (#30): the modifier of the app's own shortcuts (palette, new session, close tab, Jarvis, needs-you): Cmd on macOS, Ctrl elsewhere. Terminal keys (Ctrl+C, Ctrl+Shift+F) and Ctrl+Tab stay Ctrl. */
const APP_MOD = process.platform === 'darwin' ? 4 : 2

/** Select all in the focused field like a person: Ctrl+A, or Cmd+A on macOS (CDP needs the editing command there). */
async function selectAll(app) {
  const mac = process.platform === 'darwin'
  const base = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: mac ? 4 : 2 }
  await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(mac ? { commands: ['selectAll'] } : {}) })
  await app.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

/** D151: the end of a ready shell prompt in a Shell session: PowerShell's `PS C:\x>` on Windows, zsh/bash `%`/`$` elsewhere. */
const SHELL_PROMPT = process.platform === 'win32' ? /PS [^\n]*>\s*$/ : /[%$#>]\s*$/

/**
 * D151: shell lines a suite types into a Shell session, per system (PowerShell on Windows, zsh/bash elsewhere), so a
 * suite drives the same screen layout everywhere.
 */
const SH = process.platform === 'win32'
  ? {
      shortPrompt: "function prompt { '> ' }; Clear-Host",
      clear: 'Clear-Host',
      rows: '"ROWS=" + $Host.UI.RawUI.WindowSize.Height',
      size: '"SIZE=" + $Host.UI.RawUI.WindowSize.Width + "x" + $Host.UI.RawUI.WindowSize.Height',
      /** Stores the lines as `$f`, clears; `SH.callLines` prints them one per row. */
      defineLines: (lines) => '$f = ' + lines.map((l) => `'${l}'`).join(',') + '; Clear-Host',
      callLines: '$f'
    }
  : {
      // zsh marks a missing final newline with "%" (PROMPT_SP), which would shift the rows a suite clicks.
      shortPrompt: "PS1='> '; PROMPT='> '; RPROMPT=''; [ -n \"$ZSH_VERSION\" ] && unsetopt PROMPT_SP; clear",
      clear: 'clear',
      rows: 'echo "ROWS=$(tput lines)"',
      size: 'echo "SIZE=$(tput cols)x$(tput lines)"',
      defineLines: (lines) => "f() { printf '%s\\n' " + lines.map((l) => `'${l}'`).join(' ') + '; }; clear',
      callLines: 'f'
    }

/** How many tools Jarvis's MCP server lists; one number for every suite that checks it (update when a tool is added). */
const JARVIS_TOOL_COUNT = 116

/**
 * D151: fake agent CLIs that only start and wait (answering --version/--help), first on PATH, for suites that need a
 * running session of that kind but never its real behaviour (no OpenCode/Cursor install needed, no real model run).
 * Returns the folder.
 */
function installIdleAgents(names = ['opencode']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-idle-agents-'))
  fs.writeFileSync(path.join(dir, 'idle-agent.js'), [
    'const argv = process.argv.slice(2)',
    "if (argv.includes('--help')) { process.stdout.write('fake agent help\\n'); process.exit(0) }",
    "if (argv.includes('--version')) { process.stdout.write('9.9.9\\n'); process.exit(0) }",
    "process.stdout.write('fake agent ready\\r\\n')",
    'process.stdin.resume()',
    'setInterval(() => {}, 1 << 30)'
  ].join('\n') + '\n')
  for (const name of names) writeShim(dir, name, 'idle-agent.js')
  process.env.PATH = dir + path.delimiter + process.env.PATH
  return dir
}

/**
 * D151: makes the page act as focused. macOS does not hand focus to a window started in the background, and the
 * clipboard API refuses an unfocused document ("Document is not focused"); Windows focuses the new window anyway.
 */
async function emulateFocus(app) {
  await app.send('Page.bringToFront').catch(() => undefined)
  await app.send('Emulation.setFocusEmulationEnabled', { enabled: true })
}

/** True when a command is on PATH (`where` on Windows, `command -v` elsewhere). */
function hasCommand(name) {
  try {
    execSync(process.platform === 'win32' ? `where ${name}` : `command -v ${name}`, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * Drives the app's MAIN process through Node's inspector (launch with extraArgs ['--inspect=<port>']). Returns
 * { main(expression), close() }; `require('electron')` works inside the expression.
 */
async function connectMain(inspectPort) {
  const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${inspectPort}/json`)).json())[0] ?? null, 10000, 200)
  if (!target) throw new Error('no inspector target on port ' + inspectPort)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', () => reject(new Error('inspector ws error'))) })
  let next = 0
  const pending = new Map()
  ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } })
  const main = async (expression) => {
    const reply = await new Promise((resolve) => {
      next += 1
      pending.set(next, resolve)
      ws.send(JSON.stringify({ id: next, method: 'Runtime.evaluate', params: { expression, includeCommandLineAPI: true, awaitPromise: true, returnByValue: true } }))
    })
    if (reply.result.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails).slice(0, 300))
    return reply.result.result.value
  }
  return { main, close: () => { try { ws.close() } catch { /* closed */ } } }
}

/** A CDP session on another page (a detached window): evaluate, send, a real left click on a selector, close. */
async function connectPage(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('ws error')) })
  let counter = 0
  const pending = new Map()
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } }
  const send = (method, params = {}) => new Promise((resolve) => { const i = ++counter; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params })) })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval failed')
    return r.result.result.value
  }
  const click = async (selector, timeoutMs = 8000) => {
    const p = await waitFor(() => evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), timeoutMs, 150)
    if (!p) throw new Error('not found: ' + selector)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    }
  }
  const type = async (text) => { await send('Input.insertText', { text }) }
  const key = async (k, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
  }
  return { evaluate, send, click, type, key, close: () => { try { ws.close() } catch { /* closed */ } } }
}

/** Page targets of the app on this CDP port (devtools pages left out). */
async function pageTargets(port) {
  return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((x) => x.type === 'page' && !x.url.startsWith('devtools'))
}

module.exports = { APP_MOD, connectPage, pageTargets, ROOT, sleep, strip, waitFor, makeChecker, launchApp, stopOpencodeService, writeShim, SELECT_MOD, selectAll, SHELL_PROMPT, SH, JARVIS_TOOL_COUNT, installIdleAgents, emulateFocus, electronBinary, killApp, hasCommand, connectMain }
