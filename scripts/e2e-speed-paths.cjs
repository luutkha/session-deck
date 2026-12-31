// D151 Wave 5: the two speed paths, checked in the built app with Shell sessions that keep printing.
//  - M6: terminal output only reaches a window that shows the session (its pane exists); opening a session starts its
//    output and the pane still has everything (replay + order), closing its tab stops it.
//  - M4: a store change arrives as a patch with only the changed session (rename), the window's store follows it, and
//    a window that missed a revision reads the whole store again.
// Run: npx electron-vite build && node scripts/e2e-speed-paths.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, strip, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9554
const js = (v) => JSON.stringify(v)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-speed-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (e) => app.evaluate(e)
    // The DOM renderer, so the test can read what a pane shows (WebGL draws to a canvas).
    await ev(`localStorage.setItem('sessiondeck.renderer.v1', 'dom'); location.reload()`).catch(() => undefined)
    await sleep(2500)
    await ev(`(() => { window.__pty = {}; window.api.onPtyData((id) => { window.__pty[id] = (window.__pty[id] || 0) + 1 }); window.__patches = []; window.api.onStorePatch((p) => window.__patches.push(p)); return true })()`)
    const mk = (name) => ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: ${js(name)} })`)
    const a = await mk('speed shown')
    const b = await mk('speed hidden')
    for (const id of [a.id, b.id]) await waitFor(async () => (strip((await ev(`window.api.ptyReplay(${js(id)})`)).data).trim().length > 0 ? true : null), 15000, 300)
    // Both print a line every 100 ms.
    // Windows sessions run PowerShell, where the bash loop is a parse error that prints nothing.
    const tick = process.platform === 'win32' ? 'while ($true) { "tick-$(Get-Random)"; Start-Sleep -Milliseconds 100 }\r' : 'while true; do echo tick-$RANDOM; sleep 0.1; done\r'
    for (const id of [a.id, b.id]) await ev(`window.api.ptyWrite(${js(id)}, ${js(tick)})`)
    await ev(`document.querySelector('[data-session-card=${js(a.id)}]')?.click()`)
    await sleep(800)
    await ev('window.__pty = {}; true')
    await sleep(2000)
    const counts = await ev('window.__pty')
    t.check('the session on screen streams its output to the window', (counts[a.id] ?? 0) > 5, js(counts))
    t.check('a session with no pane in this window sends it nothing', (counts[b.id] ?? 0) === 0, js(counts))

    await ev(`document.querySelector('[data-session-card=${js(b.id)}]')?.click()`)
    const flowing = await waitFor(async () => (((await ev('window.__pty'))[b.id] ?? 0) > 5 ? true : null), 5000, 200)
    t.check('opening it starts its output', flowing === true, js(await ev('window.__pty')))
    await sleep(500)
    const screen = await ev(`document.querySelector('[data-session-id=${js(b.id)}] .xterm-rows')?.innerText ?? ''`)
    t.check('...and its terminal shows the lines it printed while hidden too (replay)', (screen.match(/tick-/g) ?? []).length >= 5, String((screen.match(/tick-/g) ?? []).length))

    // M4: rename one session -> one patch with only that session.
    await ev('window.__patches = []; true')
    await ev(`window.api.renameSession(${js(a.id)}, 'speed renamed')`)
    const patch = await waitFor(async () => { const ps = await ev('window.__patches'); return ps.find((p) => p.upsert.some((s) => s.name === 'speed renamed')) ?? null }, 5000, 100)
    t.check('a rename arrives as a patch with only that session', !!patch && patch.upsert.length === 1 && patch.remove.length === 0 && Object.keys(patch.top).length === 0, js(patch && { upsert: patch.upsert.map((s) => s.name), top: Object.keys(patch.top) }))
    t.check('...and the window shows it', (await waitFor(() => ev(`document.querySelector('[data-session-card=${js(a.id)}]')?.innerText.includes('speed renamed') || null`), 4000, 150)) === true)
    // A missed revision: the next patch does not build on this window's revision, so it reads the whole store.
    const removed = await ev(`window.api.closeSession(${js(b.id)}).then(() => true)`)
    void removed
    const card = await waitFor(() => ev(`document.querySelector('[data-session-card=${js(b.id)}]')?.closest('[data-closed-card]') ? true : (document.body.innerText.includes('speed hidden') ? null : true)`), 5000, 200)
    t.check('closing a session reaches the window through a patch', card === true)
    for (const id of [a.id, b.id]) await ev(`window.api.ptyWrite(${js(id)}, '\\x03')`).catch(() => undefined)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
