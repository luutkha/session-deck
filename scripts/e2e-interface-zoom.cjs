// D123 (#33): Settings > General > Interface size scales the whole window (Electron page zoom) and is kept per
// viewer; Settings > Terminal shows the terminal font size next to its zoom. Real clicks in the built app: 125 %
// makes the CSS viewport 1/1.25 as wide, a Shell terminal still prints and refits, the size survives a restart,
// and 100 % puts it back. Run: npx electron-vite build && node scripts/e2e-interface-zoom.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, strip, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9534
const js = (value) => JSON.stringify(value)

async function openSettings(app, page) {
  const cfg = JSON.parse(fs.readFileSync(path.join(app.userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
  await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_dialog', arguments: { name: 'settings', page } } }) })
}

async function clickAt(app, expr) {
  const p = await waitFor(() => app.evaluate(`(() => { const n = ${expr}; if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 8000, 200)
  if (!p) throw new Error('not found: ' + expr)
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
  }
}

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-uizoom-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (e) => app.evaluate(e)
    const width = () => ev('window.innerWidth')
    const w100 = await width()
    const s = await ev(`window.api.createSession({ cwd: ${js(root)}, name: 'zoom shell', agent: 'shell' })`)
    await ev(`document.querySelector('[data-session-card=${js(s.id)}]')?.click()`)
    await waitFor(async () => (strip((await ev(`window.api.ptyReplay(${js(s.id)})`)).data).trim().length > 0 ? true : null), 15000, 300)
    await sleep(1000)

    await openSettings(app, 'general')
    await waitFor(() => ev(`!!document.querySelector('[data-testid="settings-interface-zoom"]') || null`), 8000, 200)
    const choices = await ev(`[...document.querySelectorAll('[data-interface-zoom]')].map((b) => b.getAttribute('data-interface-zoom'))`)
    t.check('General offers the interface sizes 80..150 %', js(choices) === js(['80', '90', '100', '110', '125', '150']), js(choices))
    t.check('100 % is selected by default', (await ev(`document.querySelector('[data-interface-zoom="100"]').getAttribute('aria-pressed')`)) === 'true')
    await clickAt(app, `document.querySelector('[data-interface-zoom="125"]')`)
    const w125 = await waitFor(async () => { const w = await width(); return Math.abs(w - w100 / 1.25) <= 2 ? w : null }, 5000, 200)
    t.check('125 % scales the whole window (the CSS width is 1/1.25)', w125 !== null, `${w100} -> ${await width()}`)
    t.check('the choice is stored for this viewer', (await ev(`localStorage.getItem('sessiondeck.interfaceZoom')`)) === '125')
    t.check('125 % is now the pressed button', (await ev(`document.querySelector('[data-interface-zoom="125"]').getAttribute('aria-pressed')`)) === 'true')

    await openSettings(app, 'terminal')
    const font = await waitFor(() => ev(`document.querySelector('[data-testid="termview-font-size"]')?.innerText ?? null`), 8000, 200)
    t.check('Settings > Terminal shows the terminal font size in px', !!font && /font \d+ px/.test(font), String(font))
    await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(800)

    await ev(`window.api.ptyWrite(${js(s.id)}, 'echo ZOOMED-$((6*7))\\r')`)
    const printed = await waitFor(async () => (strip((await ev(`window.api.ptyReplay(${js(s.id)})`)).data).includes('ZOOMED-42') ? true : null), 10000, 300)
    t.check('the terminal still runs and prints at 125 %', printed === true)
    const rendered = await ev(`(() => { const r = document.querySelector('[data-session-id=${js(s.id)}] .xterm-screen')?.getBoundingClientRect(); return !!r && r.width > 100 && r.height > 50 })()`)
    t.check('...and its screen is drawn', rendered === true)

    // A clean quit (it flushes the renderer's localStorage, which Chromium otherwise writes in batches).
    await app.evaluate('window.api.quitApp()').catch(() => undefined)
    await waitFor(async () => { try { await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) }); return null } catch { return true } }, 20000, 300)
    app.kill()
    app = null
    await sleep(800)
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const wAfter = await app.evaluate('window.innerWidth')
    t.check('the size survives a restart', Math.abs(wAfter - w100 / 1.25) <= 2, `${wAfter} (expected ~${Math.round(w100 / 1.25)})`)
    await openSettings(app, 'general')
    await clickAt(app, `document.querySelector('[data-interface-zoom="100"]')`)
    const back = await waitFor(async () => { const w = await app.evaluate('window.innerWidth'); return Math.abs(w - w100) <= 2 ? w : null }, 5000, 200)
    t.check('100 % puts it back', back !== null, String(await app.evaluate('window.innerWidth')))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
