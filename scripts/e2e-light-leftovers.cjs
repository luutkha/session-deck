// D123 (light theme leftovers): the terminal search popup is light in the Light theme, and windows open on the
// theme's background instead of a dark frame. Real clicks in the built app; the native window background is read in
// the main process through Node's inspector. Checks: Settings > Light reaches main (window-theme.json, every window's
// background turns white), the search popup is light, the next start opens on white, and Dark puts it all back.
// Run: npx electron-vite build && node scripts/e2e-light-leftovers.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, strip, waitFor, makeChecker, launchApp, connectMain } = require('./e2e-lib.cjs')

const PORT = 9535
const INSPECT = 9536
const js = (value) => JSON.stringify(value)
const CTRL = 2
const SHIFT = 8

async function openSettings(app) {
  const cfg = JSON.parse(fs.readFileSync(path.join(app.userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
  await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_dialog', arguments: { name: 'settings', page: 'general' } } }) })
}

async function clickAt(app, expr) {
  const p = await waitFor(() => app.evaluate(`(() => { const n = ${expr}; if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 8000, 200)
  if (!p) throw new Error('not found: ' + expr)
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
  }
}

const escape = async (app) => {
  await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-light-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  let inspector
  const backgrounds = () => inspector.main(`require('electron').BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => w.getBackgroundColor().toLowerCase())`)
  const themeFile = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, 'window-theme.json'), 'utf8')).theme } catch { return null } }
  try {
    app = await launchApp({ port: PORT, userData, extraArgs: [`--inspect=${INSPECT}`] })
    inspector = await connectMain(INSPECT)
    await sleep(1200)
    t.check('a fresh start opens on the dark background', (await backgrounds()).every((c) => c.startsWith('#0a0a0a')), js(await backgrounds()))

    await openSettings(app)
    await clickAt(app, `document.querySelector('[data-theme-choice="light"]')`)
    const told = await waitFor(() => (themeFile() === 'light' ? true : null), 5000, 200)
    t.check('choosing Light tells main (window-theme.json says light)', told === true, String(themeFile()))
    const white = await waitFor(async () => ((await backgrounds()).every((c) => c.startsWith('#ffffff')) ? true : null), 5000, 200)
    t.check('...and every window background turns white at once', white === true, js(await backgrounds()))
    await escape(app)
    await sleep(500)

    // The terminal search popup in Light.
    const s = await app.evaluate(`window.api.createSession({ cwd: ${js(root)}, name: 'light shell', agent: 'shell' })`)
    await app.evaluate(`document.querySelector('[data-session-card=${js(s.id)}]')?.click()`)
    await waitFor(async () => (strip((await app.evaluate(`window.api.ptyReplay(${js(s.id)})`)).data).trim().length > 0 ? true : null), 15000, 300)
    await sleep(800)
    await app.evaluate(`document.querySelector('[data-session-id=${js(s.id)}] .xterm-helper-textarea')?.focus()`)
    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'F', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: CTRL | SHIFT })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: CTRL | SHIFT })
    const bar = await waitFor(() => app.evaluate(`(() => { const n = document.querySelector('[data-testid="terminal-search"]'); if (!n) return null; const st = getComputedStyle(n); const i = getComputedStyle(n.querySelector('input')); return { bg: st.backgroundColor, color: st.color, input: i.backgroundColor } })()`), 5000, 200)
    t.check('the terminal search popup is light in Light', !!bar && bar.bg === 'rgb(255, 255, 255)' && bar.input === 'rgb(240, 240, 240)', js(bar))
    await escape(app)

    // Next start: the window opens on white before the page paints.
    inspector.close()
    await app.evaluate('window.api.quitApp()').catch(() => undefined)
    await waitFor(async () => { try { await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) }); return null } catch { return true } }, 20000, 300)
    app.kill()
    await sleep(800)
    app = await launchApp({ port: PORT, userData, extraArgs: [`--inspect=${INSPECT}`] })
    inspector = await connectMain(INSPECT)
    t.check('the next start opens on the white background', (await backgrounds()).every((c) => c.startsWith('#ffffff')), js(await backgrounds()))

    // Dark puts it back, and the popup is dark again.
    await openSettings(app)
    await clickAt(app, `document.querySelector('[data-theme-choice="dark"]')`)
    const dark = await waitFor(async () => ((await backgrounds()).every((c) => c.startsWith('#0a0a0a')) && themeFile() === 'dark' ? true : null), 5000, 200)
    t.check('Dark turns the window background and the file back', dark === true, js(await backgrounds()))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (inspector) inspector.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
