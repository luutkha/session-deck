// D123 (macOS): a window closed to the tray comes back when the Dock icon is clicked. A Dock click cannot be sent
// through the renderer's CDP, so the main process is reached with Node's inspector: the window is closed (the real
// close path, close-to-tray on), then app 'activate' (what a Dock click emits) must show it again. Also checks the
// tray icon file loads as a 16 pt @2x image. SKIP on Windows/Linux. Run: npx electron-vite build && node scripts/e2e-dock-activate.cjs
const path = require('node:path')
const { ROOT, sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

async function main() {
  if (process.platform !== 'darwin') {
    console.log('SKIP  the Dock and app "activate" are macOS only')
    return
  }
  const t = makeChecker()
  const INSPECT = 9479
  let app
  let ws
  try {
    app = await launchApp({ port: 9478, extraArgs: [`--inspect=${INSPECT}`] })
    await sleep(1200)
    const target = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${INSPECT}/json`)).json())[0] ?? null, 8000, 200)
    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve) => ws.addEventListener('open', resolve))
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
    const visible = () => main(`require('electron').BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle().startsWith('SessionDeck'))?.isVisible() ?? null`)

    await app.evaluate(`window.api.updateSettings({ tray: { closeToTray: true } })`).catch(() => undefined)
    t.check('the main window starts visible', (await visible()) === true)
    await main(`require('electron').BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith('SessionDeck')).close()`)
    await sleep(500)
    t.check('closing it hides it to the tray (the app keeps running)', (await visible()) === false)
    await main(`require('electron').app.emit('activate')`)
    const back = await waitFor(async () => ((await visible()) === true ? true : null), 3000, 150)
    t.check('a Dock click (app "activate") shows it again', back === true)

    const size = await main(`(() => { const { nativeImage } = require('electron'); const fs = require('node:fs'); return nativeImage.createFromBuffer(fs.readFileSync(${JSON.stringify(path.join(ROOT, 'build', 'tray.png'))}), { scaleFactor: 2 }).getSize() })()`)
    t.check('the 32 px tray icon is 16 pt in the menu bar', size && size.width === 16 && size.height === 16, JSON.stringify(size))
  } catch (error) {
    t.check('no unexpected error', false, String(error && error.message ? error.message : error))
  } finally {
    if (ws) ws.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
