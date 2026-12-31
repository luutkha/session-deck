// D151 (#30): the shortcut editor in the built app, by real key presses and clicks. Defaults follow the system (Cmd on
// macOS, Ctrl elsewhere); Settings > Shortcuts records a new key; a key another command or the system uses is
// refused; Backspace removes a key; Reset all brings the defaults back; the sidebar's key chips follow; the choice
// survives a reload. On macOS the app menu no longer takes Cmd+W, so it closes the tab, not the window.
// Run: npx electron-vite build && node scripts/e2e-shortcuts.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9546
const CTRL = 2
const ALT = 1
const SHIFT = 8
const META = 4
const mac = process.platform === 'darwin'
const MOD = mac ? META : CTRL
const MODNAME = mac ? 'Cmd' : 'Ctrl'
const js = (v) => JSON.stringify(v)
const CODES = { k: ['KeyK', 75], j: ['KeyJ', 74], p: ['KeyP', 80], w: ['KeyW', 87], c: ['KeyC', 67], n: ['KeyN', 78] }

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-shortcuts-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (e) => app.evaluate(e)
    const press = async (letter, modifiers) => {
      const shifted = (modifiers & SHIFT) !== 0
      const key = letter.length === 1 ? (shifted ? letter.toUpperCase() : letter) : letter
      const [code, vk] = CODES[letter] ?? [letter, 0]
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(250)
    }
    const escape = async () => { await press('Escape', 0); await sleep(200) }
    const paletteOpen = () => ev('!!document.querySelector("[cmdk-input]")')
    const blur = () => ev('document.activeElement && document.activeElement.blur(); true')
    const click = async (selector) => {
      const p = await waitFor(() => ev(`(() => { const n = document.querySelector(${js(selector)}); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 6000, 150)
      if (!p) throw new Error('not found: ' + selector)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
      await sleep(350)
    }
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
    const openShortcuts = async () => {
      await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_dialog', arguments: { name: 'settings', page: 'shortcuts' } } }) })
      await waitFor(() => ev(`!!document.querySelector('[data-shortcuts-section]') || null`), 6000, 150)
      await sleep(600)
    }
    const keyText = (slot) => ev(`document.querySelector('[data-shortcut-key=${js(slot)}]')?.innerText ?? null`)

    // Defaults by real keys.
    await blur()
    await press('k', MOD | SHIFT)
    t.check(`${MODNAME}+Shift+K opens the palette`, (await waitFor(paletteOpen, 3000, 100)) === true)
    await escape()
    await blur()
    await press('k', MOD)
    t.check(`${MODNAME}+K outside the terminal opens it`, (await waitFor(paletteOpen, 3000, 100)) === true)
    await escape()
    t.check(`the New session chips read ${MODNAME} + Shift + N`, (await ev(`document.querySelector('[data-new-session-keys]')?.innerText.replace(/\\s+/g, '')`)) === `${MODNAME}+Shift+N`)

    // The editor.
    await openShortcuts()
    t.check('Settings > Shortcuts lists the commands with this system\'s defaults', (await keyText('palette:anywhere')) === `${MODNAME}+Shift+K` && (await keyText('jarvis:anywhere')) === `${MODNAME}+Shift+J` && (await keyText('nextTab:anywhere')) === 'Ctrl+Tab')
    t.check('...and the fixed terminal keys', ((await ev(`document.querySelector('[data-shortcuts-section]').innerText`)) ?? '').includes('Terminal keys (fixed)'))
    await click('[data-shortcut-key="palette:anywhere"]')
    t.check('clicking a key starts recording', (await keyText('palette:anywhere')) === 'Press keys…')
    await press('j', MOD | SHIFT)
    t.check('a key another command uses is refused, with which one', ((await ev(`document.querySelector('[data-shortcut-error]')?.innerText ?? ''`)) ?? '').includes('is already "Show or hide Jarvis"'))
    await press('c', MOD)
    t.check('a system key is refused', ((await ev(`document.querySelector('[data-shortcut-error]')?.innerText ?? ''`)) ?? '').includes('kept for copy, paste or the system'))
    await press('p', CTRL | ALT)
    t.check('Ctrl+Alt+P is recorded for the palette', (await waitFor(async () => ((await keyText('palette:anywhere')) === 'Ctrl+Alt+P' ? true : null), 3000, 150)) === true)
    t.check('...and saved for this viewer', JSON.parse((await ev(`localStorage.getItem('sessiondeck.shortcuts.v1')`)) ?? '{}').palette?.anywhere === 'Ctrl+Alt+P')
    await click('[data-shortcut-key="palette:outsideTerminal"]')
    await press('Backspace', 0)
    t.check('Backspace removes the outside-terminal key', (await waitFor(async () => ((await keyText('palette:outsideTerminal')) === '—' ? true : null), 3000, 150)) === true)
    await escape()
    await sleep(500)

    await blur()
    await press('k', MOD | SHIFT)
    t.check(`the old ${MODNAME}+Shift+K no longer opens the palette`, (await sleep(600), await paletteOpen()) === false)
    await press('k', MOD)
    t.check(`...nor ${MODNAME}+K (removed)`, (await sleep(600), await paletteOpen()) === false)
    await press('p', CTRL | ALT)
    t.check('Ctrl+Alt+P opens it', (await waitFor(paletteOpen, 3000, 100)) === true)
    await escape()

    await ev('location.reload()').catch(() => undefined)
    await sleep(2500)
    await blur()
    await press('p', CTRL | ALT)
    t.check('the new key survives a reload', (await waitFor(paletteOpen, 3000, 100)) === true)
    await escape()

    await openShortcuts()
    await click('[data-shortcuts-reset-all]')
    t.check('Reset all brings the defaults back', (await waitFor(async () => ((await keyText('palette:anywhere')) === `${MODNAME}+Shift+K` && (await keyText('palette:outsideTerminal')) === `${MODNAME}+K` ? true : null), 3000, 150)) === true)
    await escape()

    if (mac) {
      // The app menu no longer owns Cmd+W: it closes the active tab (outside the terminal), never the window.
      const s = await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: 'cmd w' })`)
      await ev(`document.querySelector('[data-session-card=${js(s.id)}]')?.click()`)
      await waitFor(() => ev(`!!document.querySelector('[role=tab][data-tab-id=${js(s.id)}]') || null`), 5000, 150)
      await sleep(600)
      await blur()
      await press('w', META)
      const closed = await waitFor(() => ev(`document.querySelector('[role=tab][data-tab-id=${js(s.id)}]') ? null : true`), 3000, 150)
      t.check('Cmd+W closes the tab', closed === true)
      t.check('...and the window stays open and visible', (await ev('document.visibilityState')) === 'visible')
    }
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
