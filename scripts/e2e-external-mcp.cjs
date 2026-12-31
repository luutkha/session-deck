// E2E (D147): the always-on MCP endpoint outside agents use. The built app is launched with a temp profile; its
// endpoint URL and outside token are read the way an outside client gets them (jarvis/mcp.json + jarvis/mcp-token).
// Everything is driven over that endpoint with the outside token: initialize, tools/list, real control of the app
// (a shell session and the Hub board seen in the window via CDP), then Settings > MCP through real clicks: port
// change + busy port, allowed actions (tool toggle, presets, refusal, Jarvis token unaffected), token rotation and a
// restart that keeps token, port and allow list. Jarvis's own token (in mcp.json) always keeps every tool.
// Run: node scripts/e2e-external-mcp.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { sleep, waitFor, makeChecker, launchApp, JARVIS_TOOL_COUNT } = require('./e2e-lib.cjs')

const PORT = 9525
const DEFAULT_MCP_PORT = 47321
const TOOL_COUNT = JARVIS_TOOL_COUNT

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server.address().port))
  })
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const picked = probe.address().port
      probe.close(() => resolve(picked))
    })
  })
}

const configPath = (userData) => path.join(userData, 'jarvis', 'mcp.json')
const tokenPath = (userData) => path.join(userData, 'jarvis', 'mcp-token')
const readConfig = (userData) => JSON.parse(fs.readFileSync(configPath(userData), 'utf8')).mcpServers.sessiondeck
const readToken = (userData) => fs.readFileSync(tokenPath(userData), 'utf8').trim()
const bearer = (token) => 'Bearer ' + token
const tokenOf = (cfg) => cfg.headers.Authorization.replace(/^Bearer /, '')

async function main() {
  const t = makeChecker()
  const js = (value) => JSON.stringify(value)
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-extmcp-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-extmcp-profile-'))
  const defaultPortFree = await portFree(DEFAULT_MCP_PORT)
  let app
  let blocker = null
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    let ev = (expression) => app.evaluate(expression)
    const store = async () => ev('window.api.getStore()')
    const mcpSettings = async () => {
      const stored = await store()
      const settings = stored && stored.data ? stored.data.settings : null
      return settings && settings.mcp ? settings.mcp : { port: DEFAULT_MCP_PORT, allowAll: true, allowedTools: [] }
    }
    const hookErrors = async () =>
      ev("(() => { window.__e2eErrors = window.__e2eErrors || []; window.addEventListener('error', (e) => window.__e2eErrors.push('uncaught: ' + String((e && (e.message || e.error)) || ''))); window.addEventListener('unhandledrejection', (e) => window.__e2eErrors.push('rejection: ' + String(e && e.reason))); if (!window.__e2eConsoleHooked) { window.__e2eConsoleHooked = true; const original = console.error; console.error = (...args) => { window.__e2eErrors.push('console.error: ' + args.map((a) => String(a)).join(' ')); original(...args) } } return true })()")
    const pick = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
    const textOf = (selector) => ev('(' + pick(selector) + ')?.innerText ?? ""')
    const valueOf = (selector) => ev('(' + pick(selector) + ')?.value ?? ""')
    const attrOf = (selector, name) => ev('(' + pick(selector) + ')?.getAttribute(' + JSON.stringify(name) + ') ?? ""')

    let rpcId = 0
    const postJson = async (url, token, body) => {
      const headers = { 'content-type': 'application/json' }
      if (token) headers.authorization = bearer(token)
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
      const text = await response.text()
      let json = null
      try { json = text ? JSON.parse(text) : null } catch { /* non-JSON answer */ }
      return { status: response.status, json, text }
    }
    const rpc = (url, token, method, params) => postJson(url, token, { jsonrpc: '2.0', id: ++rpcId, method, params })
    const toolCall = async (url, token, name, args = {}) => {
      const answer = await rpc(url, token, 'tools/call', { name, arguments: args })
      if (answer.json && answer.json.error) return { text: answer.json.error.message, error: true }
      return { text: answer.json.result.content[0].text, error: answer.json.result.isError === true }
    }
    const toolNames = async (url, token) => {
      const answer = await rpc(url, token, 'tools/list', {})
      return answer.json.result.tools.map((tool) => tool.name)
    }

    // ---- the endpoint and token files exist right after launch, without opening Jarvis
    const ready = await waitFor(() => (fs.existsSync(configPath(userData)) && fs.existsSync(tokenPath(userData)) ? true : null), 15000, 200)
    t.check('the app writes jarvis/mcp.json and jarvis/mcp-token at launch', !!ready)
    const cfg = readConfig(userData)
    const jarvisToken = tokenOf(cfg)
    const externalToken = readToken(userData)
    const initialPort = Number(new URL(cfg.url).port)
    t.check('the endpoint listens on 127.0.0.1 only', /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(cfg.url), cfg.url)
    t.check('it uses the preferred port 47321 when free (a busy port falls back)', defaultPortFree ? initialPort === DEFAULT_MCP_PORT : initialPort !== DEFAULT_MCP_PORT, 'freeBefore=' + defaultPortFree + ' url=' + cfg.url)
    t.check('the outside token file holds a 64-hex token that differs from Jarvis own token', /^[0-9a-f]{64}$/.test(externalToken) && /^[0-9a-f]{64}$/.test(jarvisToken) && externalToken !== jarvisToken, externalToken.slice(0, 8) + ' / ' + jarvisToken.slice(0, 8))
    t.check('the endpoint is up without opening Jarvis', !(await store()).data.sessions.some((s) => s.role === 'jarvis'))
    const noToken = await postJson(cfg.url, '', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    const wrongToken = await postJson(cfg.url, 'deadbeef'.repeat(8), { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    t.check('a call without the token or with a wrong token is refused (401)', noToken.status === 401 && wrongToken.status === 401, noToken.status + '/' + wrongToken.status)

    // ---- MCP protocol with the outside token
    const init = await rpc(cfg.url, externalToken, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e-outside', version: '0' } })
    t.check('initialize answers with the tools capability', init.json && init.json.result && init.json.result.capabilities && init.json.result.capabilities.tools !== undefined, init.text.slice(0, 160))
    let extNames = await toolNames(cfg.url, externalToken)
    const jarvisNames = await toolNames(cfg.url, jarvisToken)
    t.check(`the outside token gets the full Jarvis tool set (${TOOL_COUNT})`, extNames.length === TOOL_COUNT && ['create_session', 'get_screen_state', 'set_view', 'office_submit_task', 'restart_jarvis'].every((name) => extNames.includes(name)), String(extNames.length))
    t.check('Jarvis own token gets the same 120 tools', jarvisNames.length === TOOL_COUNT, String(jarvisNames.length))

    // ---- real control of the app over the outside endpoint
    const created = await toolCall(cfg.url, externalToken, 'create_session', { folder, name: 'ext shell', agent: 'shell', prompt: 'echo EXTERNAL_MCP_WAS_HERE' })
    t.check('outside token: create_session creates a shell session', !created.error && /Created "ext shell"/.test(created.text), created.text)
    const session = await waitFor(async () => { const s = (await store()).data.sessions.find((x) => x.name === 'ext shell'); return s || null }, 6000, 200)
    t.check('...the session is in the store', !!session && session.agent === 'shell')
    await toolCall(cfg.url, externalToken, 'open_session', { session: 'ext shell' })
    await sleep(800)
    const state = await toolCall(cfg.url, externalToken, 'get_screen_state')
    t.check('outside token: get_screen_state sees the app', !state.error && /Mode: Ops/.test(state.text) && /On screen: "ext shell"/.test(state.text), state.text.slice(0, 140))
    const hub = await toolCall(cfg.url, externalToken, 'set_view', { view: 'hub' })
    const hubShown = await waitFor(() => ev('!!document.querySelector("[data-hub-board]") || null'), 6000, 200)
    t.check('outside token: set_view hub shows the Hub board in the real window', !hub.error && !!hubShown, hub.text)
    await toolCall(cfg.url, externalToken, 'set_view', { view: 'terminal' })

    // ---- Settings > MCP through real clicks
    const centerOf = (pickExpr) => ev('(() => { const el = ' + pickExpr + '; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()')
    const press = async (point) => {
      if (!point) throw new Error('nothing to click')
      await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 })
      await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 })
      await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 })
      await sleep(250)
    }
    const click = async (pickExpr, label) => {
      const point = await waitFor(() => centerOf(pickExpr), 8000, 200)
      if (!point) throw new Error('target not found: ' + label)
      await press(point)
    }
    const keyDown = (key, code, vk, modifiers = 0) => app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
    const keyUp = (key, code, vk, modifiers = 0) => app.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
    const pressKey = async (key, code, vk) => { await keyDown(key, code, vk); await keyUp(key, code, vk); await sleep(200) }
    const typeText = async (text) => {
      for (const ch of text) {
        await app.send('Input.dispatchKeyEvent', { type: 'char', text: ch, unmodifiedText: ch, key: ch })
        await sleep(35)
      }
      await sleep(150)
    }
    const setPortText = async (value) => {
      await ev(pick('[data-mcp-port]') + '.focus()')
      // Select the old text directly: Ctrl+A does not select on macOS (and Cmd+A needs CDP's editing command).
      await ev(pick('[data-mcp-port]') + '.select()')
      await pressKey('Backspace', 'Backspace', 8)
      await typeText(String(value))
    }
    const openMcpSettings = async (label) => {
      await click('[...document.querySelectorAll(\'[aria-label="Settings"]\')].find((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 })', label)
      const open = await waitFor(() => ev('document.querySelector(\'[role=dialog]\') !== null'), 6000, 200)
      if (!open) throw new Error('Settings dialog did not open')
      await click('[...document.querySelectorAll(\'[role=dialog] button\')].find((b) => b.innerText.trim() === "MCP")', 'MCP nav')
      const shown = await waitFor(() => ev('!!document.querySelector("[data-mcp-url]") || null'), 8000, 200)
      if (!shown) throw new Error('MCP page did not show the endpoint URL')
    }

    await hookErrors()
    await openMcpSettings('Settings button')
    const uiUrl = await textOf('[data-mcp-url]')
    const uiToken = await valueOf('[data-mcp-token]')
    t.check('Settings > MCP shows the live URL and the outside token from the files', uiUrl === cfg.url && uiToken === externalToken, uiUrl + ' / ' + uiToken.slice(0, 8))
    const copies = await ev('["url", "token", "claude", "json"].map((k) => !!document.querySelector("[data-mcp-copy=" + k + "]"))')
    t.check('the page has Copy buttons for the URL, token, Claude Code command and JSON config', Array.isArray(copies) && copies.every(Boolean), js(copies))
    const snippet = await textOf('[data-mcp-snippet="claude"]')
    t.check('the Claude Code command carries the URL and the outside token', snippet.trim() === 'claude mcp add --transport http sessiondeck ' + cfg.url + ' --header "Authorization: Bearer ' + externalToken + '" --scope user', snippet.slice(0, 120))
    const summary = (await textOf('[data-mcp-summary]')).trim()
    const allowAllPressed = await attrOf('[data-mcp-preset="all"]', 'aria-pressed')
    t.check('default allow list: all 120 actions allowed and Allow all pressed', summary === 'All ' + TOOL_COUNT + ' actions allowed.' && allowAllPressed === 'true', summary + ' / ' + allowAllPressed)

    // ---- port: apply a free port live, then a busy port is refused
    const newPort = await freePort()
    t.check('picked a free port for the port change', newPort !== initialPort && newPort !== DEFAULT_MCP_PORT, String(newPort))
    await setPortText(newPort)
    await click(pick('[data-mcp-apply]'), 'Apply port')
    const applied = await waitFor(async () => {
      const stored = await mcpSettings()
      const info = await ev('window.api.jarvisMcpInfo()')
      return stored.port === newPort && info.port === newPort && info.portBusy === false && info.url === 'http://127.0.0.1:' + newPort + '/mcp' ? info : null
    }, 10000, 250)
    t.check('Apply saves the new port and rebinds the endpoint to it', !!applied, js(applied && applied.url))
    const newUrl = 'http://127.0.0.1:' + newPort + '/mcp'
    t.check('jarvis/mcp.json is rewritten with the new URL', readConfig(userData).url === newUrl, readConfig(userData).url)
    const newNames = await toolNames(newUrl, externalToken)
    t.check('the new port answers the outside token with all 120 tools', newNames.length === TOOL_COUNT, String(newNames.length))
    const oldUrlGone = await waitFor(async () => { try { await fetch(cfg.url, { method: 'POST', body: '{}', signal: AbortSignal.timeout(1500) }); return null } catch { return true } }, 6000, 300)
    t.check('the old port no longer answers', !!oldUrlGone, cfg.url)

    blocker = net.createServer()
    await listen(blocker, 0)
    const busyPort = blocker.address().port
    await setPortText(busyPort)
    await click(pick('[data-mcp-apply]'), 'Apply busy port')
    const busyState = await waitFor(async () => {
      const stored = await mcpSettings()
      const info = await ev('window.api.jarvisMcpInfo()')
      return stored.port === busyPort && info.portBusy === true && info.port === newPort ? info : null
    }, 10000, 250)
    const busyText = await textOf('[data-mcp-status-text]')
    t.check('a busy port is refused: the endpoint stays on the old port and the page says the port is busy', !!busyState && busyText.includes('is busy'), js(busyState && busyState.port) + ' | ' + busyText)
    const stillWorks = await toolNames(newUrl, externalToken)
    t.check('...the old URL still works', stillWorks.length === TOOL_COUNT, String(stillWorks.length))
    await new Promise((resolve) => blocker.close(resolve))
    blocker = null
    await setPortText(newPort)
    await click(pick('[data-mcp-apply]'), 'Apply restored port')
    const restored = await waitFor(async () => { const info = await ev('window.api.jarvisMcpInfo()'); const stored = await mcpSettings(); return stored.port === newPort && info.port === newPort && info.portBusy === false ? info : null }, 10000, 250)
    t.check('after freeing the port and applying the previous port again, the busy warning is gone', !!restored)

    // ---- allowed actions for the outside token
    await click(pick('[data-mcp-tool="create_session"]'), 'create_session checkbox')
    const restricted = await waitFor(async () => { const s = await mcpSettings(); return s.allowAll === false && !s.allowedTools.includes('create_session') && s.allowedTools.includes('list_sessions') ? s : null }, 6000, 200)
    extNames = await toolNames(newUrl, externalToken)
    t.check('unchecking create_session stores an explicit allow list of 119 tools', !!restricted && restricted.allowedTools.length === TOOL_COUNT - 1 && extNames.length === TOOL_COUNT - 1 && !extNames.includes('create_session'), (restricted ? restricted.allowedTools.length : 'null') + ' / ' + extNames.length)
    const refused = await toolCall(newUrl, externalToken, 'create_session', { folder, name: 'blocked one', agent: 'shell' })
    const blockedMade = (await store()).data.sessions.some((s) => s.name === 'blocked one')
    t.check('a blocked action is refused with a clear message and changes nothing', refused.error && refused.text.includes('not allowed for external MCP: create_session') && !blockedMade, refused.text)
    const jarvisStill = await toolNames(newUrl, jarvisToken)
    t.check('Jarvis own token still gets all 120 tools', jarvisStill.length === TOOL_COUNT && jarvisStill.includes('create_session'), String(jarvisStill.length))
    await click(pick('[data-mcp-preset="readonly"]'), 'Read-only preset')
    const readOnly = await waitFor(async () => { const s = await mcpSettings(); return s.allowAll === false && s.allowedTools.length > 0 && s.allowedTools.length < TOOL_COUNT ? s : null }, 6000, 200)
    extNames = await toolNames(newUrl, externalToken)
    const roPressed = await attrOf('[data-mcp-preset="readonly"]', 'aria-pressed')
    t.check('Read-only keeps only inspect tools for the outside token', !!readOnly && extNames.length === readOnly.allowedTools.length && extNames.includes('get_screen_state') && extNames.includes('list_sessions') && !extNames.includes('create_session') && !extNames.includes('set_view') && !extNames.includes('restart_jarvis') && roPressed === 'true', extNames.length + ' / ' + roPressed)
    await click(pick('[data-mcp-preset="all"]'), 'Allow all preset')
    const allBack = await waitFor(async () => { const s = await mcpSettings(); const names = await toolNames(newUrl, externalToken); return s.allowAll === true && names.length === TOOL_COUNT ? true : null }, 6000, 200)
    t.check('Allow all restores every tool for the outside token', !!allBack)
    await click(pick('[data-mcp-tool="restart_jarvis"]'), 'restart_jarvis checkbox')
    const oneOff = await waitFor(async () => { const s = await mcpSettings(); return s.allowAll === false && !s.allowedTools.includes('restart_jarvis') && s.allowedTools.length === TOOL_COUNT - 1 ? s : null }, 6000, 200)
    const namesOneOff = await toolNames(newUrl, externalToken)
    await click(pick('[data-mcp-tool="restart_jarvis"]'), 'restart_jarvis checkbox again')
    const backAll = await waitFor(async () => (await mcpSettings()).allowAll === true, 6000, 200)
    t.check('an individual checkbox toggles one action off and back (returns to allow-all)', !!oneOff && namesOneOff.length === TOOL_COUNT - 1 && !namesOneOff.includes('restart_jarvis') && !!backAll, String(namesOneOff.length))

    // ---- token rotation
    const beforeRotate = readToken(userData)
    await click(pick('[data-mcp-rotate]'), 'New token')
    const rotated = await waitFor(async () => { const token = readToken(userData); return token !== beforeRotate && /^[0-9a-f]{64}$/.test(token) ? token : null }, 8000, 200)
    const uiTokenAfter = await valueOf('[data-mcp-token]')
    const oldTokenStatus = (await rpc(newUrl, beforeRotate, 'tools/list', {})).status
    const newTokenStatus = (await rpc(newUrl, rotated || beforeRotate, 'tools/list', {})).status
    const jarvisAfterRotate = await toolNames(newUrl, jarvisToken)
    t.check('New token saves a new token file: the old token gets 401, the new one works and Jarvis is unaffected', !!rotated && uiTokenAfter === rotated && oldTokenStatus === 401 && newTokenStatus === 200 && jarvisAfterRotate.length === TOOL_COUNT, oldTokenStatus + '/' + newTokenStatus + '/' + jarvisAfterRotate.length)

    // ---- persist a restriction, restart with the same profile
    await click(pick('[data-mcp-preset="readonly"]'), 'Read-only preset before restart')
    const roStored = await waitFor(async () => { const s = await mcpSettings(); return s.allowAll === false && s.allowedTools.length > 0 && s.allowedTools.length < TOOL_COUNT ? s : null }, 6000, 200)
    const roCount = roStored ? roStored.allowedTools.length : 0
    const errorsInDialog = await ev('window.__e2eErrors.slice()')
    t.check('no renderer errors on the MCP page', Array.isArray(errorsInDialog) && errorsInDialog.length === 0, js(errorsInDialog))
    await pressKey('Escape', 'Escape', 27)
    const closed = await waitFor(() => ev('document.querySelector(\'[role=dialog]\') === null'), 5000, 200)
    t.check('Escape closes Settings', !!closed)
    app.kill()
    app = null
    await waitFor(async () => { try { await fetch('http://127.0.0.1:' + PORT + '/json', { signal: AbortSignal.timeout(1500) }); return null } catch { return true } }, 20000, 500)
    await sleep(600)
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    ev = (expression) => app.evaluate(expression)
    await hookErrors()
    const tokenAfter = readToken(userData)
    const cfgAfter = await waitFor(async () => { try { const answer = await rpc(newUrl, tokenAfter, 'tools/list', {}); return answer.status === 200 ? readConfig(userData) : null } catch { return null } }, 15000, 300)
    t.check('after a restart the same token, port and allow list are kept', tokenAfter === rotated && !!cfgAfter && cfgAfter.url === newUrl && (await mcpSettings()).allowAll === false, cfgAfter ? cfgAfter.url : readConfig(userData).url)
    const namesAfter = await toolNames(newUrl, tokenAfter)
    t.check('after a restart the outside token still works and is still limited to the read-only actions', namesAfter.length === roCount && !namesAfter.includes('create_session'), namesAfter.length + '/' + roCount)
    const jarvisAfter = await toolNames(newUrl, tokenOf(readConfig(userData)))
    t.check('after a restart Jarvis own token still gets all 120 tools', jarvisAfter.length === TOOL_COUNT, String(jarvisAfter.length))
    await openMcpSettings('Settings button (after restart)')
    const uiAfter = await waitFor(async () => {
      const token = await valueOf('[data-mcp-token]')
      const port = await valueOf('[data-mcp-port]')
      const pressed = await attrOf('[data-mcp-preset="readonly"]', 'aria-pressed')
      return token === tokenAfter && port === String(newPort) && pressed === 'true' ? true : null
    }, 8000, 200)
    t.check('Settings > MCP after the restart shows the saved port, token and Read-only preset', !!uiAfter)
    const errorsAfter = await ev('window.__e2eErrors.slice()')
    t.check('no renderer errors after the restart', Array.isArray(errorsAfter) && errorsAfter.length === 0, js(errorsAfter))
  } catch (error) {
    t.check('run completed without exception', false, String((error && error.stack) || error))
  } finally {
    if (blocker) { try { blocker.close() } catch { /* closing */ } }
    if (app) app.kill()
    await sleep(600)
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* leave to OS temp cleanup */ }
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* leave to OS temp cleanup */ }
  }
  process.exit(t.summary() ? 1 : 0)
}

main()
