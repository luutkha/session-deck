// E2E: "Reset Terminal Modes" in the terminal right-click menu. A program that leaves the alternate screen / mouse reporting
// on (Claude's fullscreen UI after failing to start) takes away scrollback, the wheel and text selection; the menu row
// switches them off again without erasing anything.
// Run: npx electron-vite build && node scripts/e2e-resetmodes.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9500
const js = (value) => JSON.stringify(value)

async function main() {
  const t = makeChecker()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-resetmodes-'))
  const userData = path.join(root, 'userdata')
  const work = path.join(root, 'work')
  fs.mkdirSync(userData)
  fs.mkdirSync(work)
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (expr) => app.evaluate(expr)
    const mouse = async (x, y, button) => {
      await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
      await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, buttons: button === 'right' ? 2 : 1, clickCount: 1 })
      await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1 })
    }
    const s = await ev(`window.api.createSession({ cwd: ${js(work)}, name: 'reset-modes', agent: 'shell' })`)
    await waitFor(() => ev(`!!document.querySelector('[data-session-card="${s.id}"]')`), 10000, 200)
    await ev(`document.querySelector('[data-session-card="${s.id}"]').click()`)
    await waitFor(() => ev(`!!document.querySelector('[data-session-id=${js(s.id)}] .xterm-screen')`), 15000, 300)
    await sleep(1500)
    // D151: PowerShell on Windows, the login shell (zsh/bash) elsewhere.
    const win = process.platform === 'win32'
    const lines = win ? "1..300 | ForEach-Object { 'LINE-' + $_ }" : 'for i in $(seq 1 300); do echo LINE-$i; done'
    await ev(`window.api.ptyWrite(${js(s.id)}, ${js(lines + '\r')})`)
    await sleep(3000)
    // D155 (xterm 6): the buffer scrolls in xterm's own scrollbar, not .xterm-viewport: read its slider. bar = track px,
    // slider = thumb px (0 when hidden: nothing to scroll), fromBottom = px between the thumb and the end of the track.
    const scrollInfo = () => ev(`(() => { const b = document.querySelector('[data-session-id=${js(s.id)}] .xterm-scrollable-element > .scrollbar.vertical'); const sl = b && b.querySelector('.slider'); if (!b || !sl) return null; const br = b.getBoundingClientRect(); const sr = sl.getBoundingClientRect(); return { bar: Math.round(br.height), slider: Math.round(sr.height), fromBottom: Math.round(br.bottom - sr.bottom) } })()`)
    const hasScrollback = (i) => i !== null && i.slider > 0 && i.slider < i.bar / 2
    const before = await scrollInfo()
    t.check('before: the terminal has scrollback', hasScrollback(before), js(before))

    // ---- the program leaves the alternate screen switched on (what a failed full-screen start does)
    const enter = win ? "[Console]::Write(([char]27)+'[?1049h'+([char]27)+'[?1000h'+([char]27)+'[?1006h')" : "printf '\\033[?1049h\\033[?1000h\\033[?1006h'"
    await ev(`window.api.ptyWrite(${js(s.id)}, ${js(enter + String.fromCharCode(13))})`)
    await sleep(1500)
    const stuck = await scrollInfo()
    t.check('stuck: the alternate screen has no scrollback', stuck !== null && !hasScrollback(stuck), js(stuck))

    // ---- right-click > Reset Terminal Modes
    const c = await ev(`(() => { const r = document.querySelector('[data-session-id=${js(s.id)}] .xterm-screen').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    await mouse(c.x, c.y, 'right')
    const open = await waitFor(() => ev('!!document.querySelector("[data-testid=terminal-context-menu]")'), 3000, 100)
    t.check('the right-click menu opens even while mouse reporting is on', !!open)
    const items = await ev('[...document.querySelectorAll("[data-testid=terminal-context-menu] [role=menuitem]")].map((n) => n.innerText.split("\\n")[0].trim())')
    t.check('the menu has Reset Terminal Modes', items.includes('Reset Terminal Modes'), js(items))
    const r = await ev(`(() => { const n = [...document.querySelectorAll('[data-testid=terminal-context-menu] [role=menuitem]')].find((m) => m.innerText.split('\\n')[0].trim() === 'Reset Terminal Modes'); if (!n) return null; const b = n.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()`)
    if (r !== null) await mouse(r.x, r.y, 'left')
    await sleep(800)
    const after = await scrollInfo()
    t.check('after: the scrollback is back (nothing was erased)', hasScrollback(after) && after.fromBottom <= 2, js(after))

    // ---- and the wheel scrolls it again
    // A CDP wheel event is one notch to xterm 6 whatever its deltaY (it reads wheelDeltaY): send six real-sized ones.
    for (let i = 0; i < 6; i += 1) { await app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c.x, y: c.y, deltaX: 0, deltaY: -120 }); await sleep(40) }
    await sleep(500)
    const up = await scrollInfo()
    t.check('the wheel scrolls back up through the old output', up !== null && up.fromBottom > 40, js(up))
  } catch (error) {
    t.check('reset-modes e2e ran without an exception', false, String(error))
  } finally {
    if (app) app.kill()
    await sleep(500)
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* a shell or the app may still hold the folder: leave it to the OS temp cleanup */ }
  }
  process.exit(t.summary() === 0 ? 0 : 1)
}

main()
