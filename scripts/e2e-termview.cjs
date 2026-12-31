// E2E (terminal comfort): Ctrl+= / Ctrl+0 / Ctrl+wheel zoom the real terminal panes live and the profile
// persists (localStorage + restart); the Settings > Terminal page shows the zoom and applies scrollback.
// Run: node scripts/e2e-termview.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ROOT, sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')
// D151: print a line in the session's shell (PowerShell on Windows, the login shell elsewhere).
const SAY = process.platform === 'win32' ? 'Write-Host' : 'echo'

const PORT = 9453

async function main() {
  const t = makeChecker()
  let app
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-termview-'))
  const userData = path.join(root, 'userdata')
  const proj = path.join(root, 'proj')
  fs.mkdirSync(userData)
  fs.mkdirSync(proj)
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (expr) => app.evaluate(expr)
    const js = (value) => JSON.stringify(value)
    const zoomOf = () => ev(`JSON.parse(localStorage.getItem('sessiondeck.termview.v1') ?? '{"zoomPercent":100}').zoomPercent`)
    const screenWidth = () => ev('Math.round(document.querySelector(".xterm-screen")?.getBoundingClientRect().width ?? 0)')

    const s = await ev(`window.api.createSession({ cwd: ${js(proj)}, name: 'termview', agent: 'shell' })`)
    await sleep(1500)
    await ev(`[...document.querySelectorAll('[role="treeitem"][data-session-card]')].find((n) => n.innerText.includes('termview')).click()`)
    await waitFor(() => ev('!!document.querySelector(".xterm-screen")'), 15000, 300)
    await sleep(1000)

    // Focus the terminal (the custom key handler only sees focused xterm events).
    const rect = await ev('(() => { const r = document.querySelector(".xterm-screen").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()')
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', buttons: 1, clickCount: 1 })
    await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', buttons: 0, clickCount: 1 })
    await sleep(300)

    const canvasMetric = () => ev('(() => { const c = document.querySelector(".xterm-screen canvas"); return c === null ? null : c.height })()')
    const rowsBefore = await canvasMetric()
    /** The pty's real width as the shell sees it (proves the zoom reached the process through ptyResize). */
    const shellWidth = async () => {
      const widthLine = process.platform === 'win32' ? 'Write-Host ("W=" + [Console]::WindowWidth)' : 'echo "W=$(tput cols)"'
      await ev(`window.api.ptyWrite(${js(s.id)}, ${js(widthLine + '\r')})`)
      await sleep(700)
      const text = await ev(`window.api.ptyReplay(${js(s.id)}).then((r) => r.data)`)
      const matches = [...String(text).matchAll(/W=(\d+)/g)]
      return matches.length === 0 ? null : Number(matches[matches.length - 1][1])
    }
    const widthBefore = await shellWidth()

    const ctrlKey = async (key, code, vk, modifiers) => {
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(250)
    }

    // ---- Ctrl+= x3 → 130%
    await ctrlKey('=', 'Equal', 187, 2)
    await ctrlKey('=', 'Equal', 187, 2)
    await ctrlKey('=', 'Equal', 187, 2)
    const zoomed = await waitFor(async () => ((await zoomOf()) === 130 ? 130 : null), 4000, 200)
    t.check('Ctrl+= x3 zooms to 130% and persists it', !!zoomed, String(await zoomOf()))
    const rowsAfter = await canvasMetric()
    const widthAfter = await shellWidth()
    // A bigger font fits fewer COLUMNS: the pty receives the new size through the existing fit path.
    t.check('zooming refits the pane live (the pty width shrinks)', widthBefore !== null && widthAfter !== null && widthAfter < widthBefore, `${String(widthBefore)} -> ${String(widthAfter)} cols`)

    // ---- Ctrl+0 resets to 100%
    await ctrlKey('0', 'Digit0', 48, 2)
    const reset = await waitFor(async () => ((await zoomOf()) === 100 ? 100 : null), 4000, 200)
    t.check('Ctrl+0 resets to 100%', !!reset, String(await zoomOf()))

    // ---- Terminal search (W3): Ctrl+Shift+F, typed query, count, Enter/Shift+Enter, Esc refocus.
    // Put a known line in the buffer first (twice one word, once another).
    await ev(`window.api.ptyWrite(${js(s.id)}, "${SAY} 'SEARCH-ONE SEARCH-TWO SEARCH-ONE'\\r")`)
    const echoed = await waitFor(
      async () => String(await ev(`window.api.ptyReplay(${js(s.id)}).then((r) => r.data)`)).includes('SEARCH-TWO'),
      6000,
      200
    )
    t.check('the search target line is in the terminal buffer', !!echoed)

    // The custom key handler only sees focused xterm events; click the pane again (same centre as before).
    await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', buttons: 1, clickCount: 1 })
    await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', buttons: 0, clickCount: 1 })
    await sleep(250)
    await ctrlKey('F', 'KeyF', 70, 10) // Ctrl (2) + Shift (8)
    const searchOpen = await waitFor(() => ev('!!document.querySelector("[data-testid=terminal-search]")'), 4000, 200)
    const focusedInput = await ev('document.activeElement?.getAttribute("aria-label") ?? null')
    t.check('Ctrl+Shift+F opens the search bar with its input focused', !!searchOpen && focusedInput === 'Find in terminal', String(focusedInput))

    const countText = () => ev('document.querySelector("[data-testid=terminal-search-count]")?.textContent ?? null')
    await app.send('Input.insertText', { text: 'SEARCH-ONE' })
    // Four: the echoed command line has it twice, the command's output twice.
    const firstCount = await waitFor(async () => { const value = await countText(); return value === '1/4' ? value : null }, 5000, 200)
    t.check('typing a query jumps to the first of four matches', firstCount === '1/4', String(await countText()))

    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 })
    const secondCount = await waitFor(async () => { const value = await countText(); return value === '2/4' ? value : null }, 4000, 200)
    t.check('Enter cycles to the next match', secondCount === '2/4', String(await countText()))

    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 })
    const backCount = await waitFor(async () => { const value = await countText(); return value === '1/4' ? value : null }, 4000, 200)
    t.check('Shift+Enter cycles back to the previous match', backCount === '1/4', String(await countText()))

    // Replace the query with one that cannot match: the counter says so.
    await ev(`(() => {
      const i = document.querySelector('[data-testid="terminal-search"] input')
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(i, 'NO-SUCH-TEXT')
      i.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    const noMatch = await waitFor(async () => { const value = await countText(); return value === 'No matches' ? value : null }, 4000, 200)
    t.check('a query with no match says "No matches"', noMatch === 'No matches', String(await countText()))

    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, modifiers: 0 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, modifiers: 0 })
    const searchClosed = await waitFor(
      () => ev('!document.querySelector("[data-testid=terminal-search]") && document.activeElement?.classList.contains("xterm-helper-textarea") === true'),
      4000,
      200
    )
    t.check('Esc closes the bar and gives the keyboard back to the terminal', !!searchClosed)

    // D155: xterm 6 draws its own scrollbar (VS Code's): no arrow buttons, slider coloured by the terminal theme.
    const scrollbar = await ev(`(() => {
      const bar = document.querySelector('.xterm .xterm-scrollable-element > .scrollbar.vertical')
      const slider = bar && bar.querySelector('.slider')
      const vp = document.querySelector('.xterm-viewport')
      return { bar: !!bar, arrows: document.querySelectorAll('.xterm .scrollbar .scra').length, slider: slider ? getComputedStyle(slider).backgroundColor : null, nativeBar: vp ? vp.offsetWidth - vp.clientWidth : null }
    })()`)
    t.check(
      "the terminal has xterm 6's own scrollbar: no arrow buttons, the muted theme slider, no empty native bar (D155)",
      scrollbar.bar === true && scrollbar.arrows === 0 && scrollbar.slider === 'rgba(176, 176, 176, 0.28)' && scrollbar.nativeBar === 0,
      JSON.stringify(scrollbar)
    )
    const surface = await ev(`getComputedStyle(document.querySelector('.terminal-workspace, .terminal-host')).backgroundColor`)
    t.check('the terminal surface is the app background, not black (D155)', surface === 'rgb(10, 10, 10)', String(surface))

    // ---- D155: Alt+Left still jumps a word (xterm 6 dropped the rewrite; keymap.altWordJumpSequence restores it)
    if (process.platform === 'win32') {
      await ev(`window.api.ptyWrite(${js(s.id)}, ${js('cls\r')})`)
      await sleep(600)
      await app.send('Input.insertText', { text: 'Write-Host aaa bbb' })
      await sleep(300)
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 1 })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 1 })
      await sleep(300)
      await app.send('Input.insertText', { text: 'X' })
      await sleep(200)
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 })
      const jumped = await waitFor(async () => {
        const text = await ev(`window.api.ptyReplay(${js(s.id)}).then((r) => r.data)`)
        return /aaa Xbbb/.test(String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')) ? true : null
      }, 5000, 250)
      t.check('Alt+Left jumps back one word in PowerShell, like xterm 5 did (D155)', jumped === true)
    }

    // ---- Ctrl+wheel zooms without scrolling the buffer
    // Scrollback to scroll through (the word-jump check above ran cls).
    await ev(`window.api.ptyWrite(${js(s.id)}, ${js(process.platform === 'win32' ? '1..200 | ForEach-Object { "line $_" }\r' : 'seq 1 200\r')})`)
    await sleep(1500)
    /** D155: xterm 6 scrolls inside its own scrollable element; 'at the bottom' = the slider touches the end of its bar. */
    const atBottom = () => ev('(() => { const b = document.querySelector(".xterm .scrollbar.vertical"); const s = b && b.querySelector(".slider"); if (!b || !s) return null; const br = b.getBoundingClientRect(); const sr = s.getBoundingClientRect(); return Math.abs(sr.bottom - br.bottom) <= 2 })()')
    const scrollBefore = await atBottom()
    await app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x, y: rect.y, deltaX: 0, deltaY: -120, modifiers: 2 })
    await sleep(400)
    const wheelZoom = await waitFor(async () => ((await zoomOf()) === 110 ? 110 : null), 4000, 200)
    const scrollAfter = await atBottom()
    t.check('Ctrl+wheel zooms in one step (no buffer scroll: still at the bottom)', !!wheelZoom && scrollBefore === true && scrollAfter === true, `zoom=${String(await zoomOf())} atBottom ${String(scrollBefore)} -> ${String(scrollAfter)}`)
    // Control: a plain wheel DOES scroll up, so the check above can fail.
    await app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x, y: rect.y, deltaX: 0, deltaY: -360, modifiers: 0 })
    const scrolledUp = await waitFor(async () => ((await atBottom()) === false ? true : null), 3000, 150)
    t.check('a plain wheel scrolls the buffer up (control for the Ctrl+wheel check)', scrolledUp === true)
    await app.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x, y: rect.y, deltaX: 0, deltaY: 100000, modifiers: 0 })
    await sleep(300)

    // ---- Settings > Terminal shows the live zoom and applies scrollback
    /** The pty's real height as the shell sees it (D155: a taller line height means fewer rows). */
    const shellHeight = async () => {
      const line = process.platform === 'win32' ? 'Write-Host ("H=" + [Console]::WindowHeight)' : 'echo "H=$(tput lines)"'
      await ev(`window.api.ptyWrite(${js(s.id)}, ${js(line + '\r')})`)
      await sleep(700)
      const text = await ev(`window.api.ptyReplay(${js(s.id)}).then((r) => r.data)`)
      const matches = [...String(text).matchAll(/H=(\d+)/g)]
      return matches.length === 0 ? null : Number(matches[matches.length - 1][1])
    }
    const rowsAtDefaultLine = await shellHeight()
    await ev(`window.api.updateSettings({})`)
    await ev(`document.querySelector('[aria-label="Settings"], [aria-label="Open Settings"]')?.click()`)
    await sleep(500)
    await ev(`[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Terminal')?.click()`)
    await sleep(400)
    const shown = await waitFor(() => ev('document.querySelector(\'[data-testid="termview-zoom"]\')?.innerText ?? null'), 4000, 200)
    t.check('the Terminal settings page shows the current zoom', shown === '110%', String(shown))
    await ev(`(() => {
      const i = document.querySelector('[aria-label="Scrollback lines"]')
      // React tracks the input value; the NATIVE setter keeps the input event from being deduped.
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(i, '1000')
      i.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await sleep(200)
    await ev(`[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Apply')?.click()`)
    await sleep(400)
    const scrollback = await ev(`JSON.parse(localStorage.getItem('sessiondeck.termview.v1') ?? '{}').scrollbackLines ?? null`)
    t.check('applying a scrollback setting persists it', scrollback === 1000, String(scrollback))

    // D155: line height and text weight, live.
    const lineLabel = () => ev('document.querySelector(\'[data-testid="termview-line-height"]\')?.innerText ?? null')
    t.check('the Terminal settings page shows the default line height 1.10 (D155)', (await lineLabel()) === '1.10', String(await lineLabel()))
    for (let i = 0; i < 4; i += 1) {
      await ev(`document.querySelector('[aria-label="Increase line height"]')?.click()`)
      await sleep(150)
    }
    const storedLine = await ev(`JSON.parse(localStorage.getItem('sessiondeck.termview.v1') ?? '{}').lineHeight ?? null`)
    t.check('Increase line height x4 shows and stores 1.30 (D155)', (await lineLabel()) === '1.30' && storedLine === 1.3, `${String(await lineLabel())} stored=${String(storedLine)}`)
    await ev(`document.querySelector('[data-font-weight="light"]')?.click()`)
    await sleep(200)
    const storedWeight = await ev(`JSON.parse(localStorage.getItem('sessiondeck.termview.v1') ?? '{}').fontWeight ?? null`)
    const lightPressed = await ev(`document.querySelector('[data-font-weight="light"]')?.getAttribute('aria-pressed') ?? null`)
    t.check('Text weight Light is pressed and stored (D155)', storedWeight === 'light' && lightPressed === 'true', `${String(storedWeight)} ${String(lightPressed)}`)

    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await sleep(600)
    const rowsAtTallLine = await shellHeight()
    t.check(
      'a taller line height reaches the shell live: fewer rows (D155)',
      typeof rowsAtDefaultLine === 'number' && typeof rowsAtTallLine === 'number' && rowsAtTallLine < rowsAtDefaultLine,
      `${String(rowsAtDefaultLine)} -> ${String(rowsAtTallLine)}`
    )

    // ---- a graceful restart keeps the zoom
    await app.evaluate('window.api.quitApp()').catch(() => undefined)
    await sleep(6000)
    app.kill()
    await sleep(1500)
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const kept = await ev(`JSON.parse(localStorage.getItem('sessiondeck.termview.v1') ?? '{}').zoomPercent ?? null`)
    t.check('the zoom survives the restart', kept === 110, String(kept))
  } catch (error) {
    t.check('run completed without exception', false, String(error && error.stack || error))
  } finally {
    if (app) app.kill()
    await sleep(500)
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* a shell or the app may still hold the folder: leave it to the OS temp cleanup */ }
    process.exit(t.summary() ? 1 : 0)
  }
}
main()
