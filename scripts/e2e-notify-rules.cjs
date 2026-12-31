// D151 (#31): notification rules, quiet hours and a per-session mute in the built app. Desktop notices are recorded
// to a file (SESSIONDECK_E2E_NOTIFY_FILE) and attention sounds through the renderer's own event; attention is raised
// through the real hook server (Stop = finished, Notification = permission). Real clicks in Settings > General and a
// real palette item. Run: npx electron-vite build && node scripts/e2e-notify-rules.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, APP_MOD } = require('./e2e-lib.cjs')

const PORT = 9545
const CTRL = 2
const SHIFT = 8
const js = (v) => JSON.stringify(v)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-notify-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const notices = path.join(root, 'notices.jsonl')
  const endpointFile = path.join(root, 'endpoint.json')
  process.env.SESSIONDECK_E2E_NOTIFY_FILE = notices
  process.env.SESSIONDECK_E2E_ENDPOINT_FILE = endpointFile
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (e) => app.evaluate(e)
    await ev('window.api.updateSettings({ tray: { notifyOnlyWhenUnfocused: false } })')
    const ids = {}
    for (const name of ['Alpha', 'Beta', 'Gamma']) ids[name] = (await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: ${js(name)} })`)).id
    await sleep(1200)
    await ev(`(() => { window.__sounds = []; window.api.onAttentionSound((id, event) => window.__sounds.push(id + ':' + event)); return true })()`)
    const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'))
    const hook = (id, name) => fetch(`http://127.0.0.1:${endpoint.port}/hook/${id}/${name}`, { method: 'POST', headers: { 'x-token': endpoint.token, 'content-type': 'application/json' }, body: JSON.stringify(name === 'Notification' ? { message: 'Allow Bash?' } : {}) })
    const read = () => { try { return fs.readFileSync(notices, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
    const sounds = () => ev('window.__sounds.slice()')
    const reset = async () => { fs.writeFileSync(notices, ''); await ev('window.__sounds.length = 0'); for (const id of Object.values(ids)) await ev(`window.api.clearAttention(${js(id)})`) ; await sleep(300) }
    const key = async (k, code, vk, modifiers = 0) => {
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(150)
    }
    const click = async (selector) => {
      const p = await waitFor(() => ev(`(() => { const n = document.querySelector(${js(selector)}); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 6000, 150)
      if (!p) throw new Error('not found: ' + selector)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
      await sleep(400)
    }
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
    const openSettings = async () => {
      await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_dialog', arguments: { name: 'settings', page: 'general' } } }) })
      await waitFor(() => ev(`!!document.querySelector('[data-notify-rules]') || null`), 6000, 150)
      await sleep(700) // the dialog's open animation: a click before it settles misses
    }
    const tray = async () => (await ev('window.api.getStore()')).data.settings.tray

    // Defaults: a finished turn notifies and plays.
    await reset()
    await hook(ids.Alpha, 'Stop')
    const first = await waitFor(() => (read().length > 0 ? read() : null), 5000, 200)
    t.check('by default a finished turn gives a desktop notice', js(first) === js([{ title: 'Alpha', body: 'Finished, waiting for you' }]), js(read()))
    t.check('...and a sound', (await waitFor(async () => ((await sounds()).includes(ids.Alpha + ':done') ? true : null), 3000, 150)) === true)

    // Settings > General: turn "Finished a turn" off (a real click).
    await openSettings()
    await click('[data-notify-reason="notifyDone"]')
    t.check('the Finished checkbox turns notifyDone off', (await waitFor(async () => ((await tray()).notifyDone === false ? true : null), 3000, 150)) === true)
    await key('Escape', 'Escape', 27)
    await reset()
    await hook(ids.Beta, 'Stop')
    await hook(ids.Gamma, 'Notification')
    await sleep(1200)
    t.check('with Finished off, only the permission request notifies', js(read()) === js([{ title: 'Gamma', body: 'Needs your permission' }]) || js(read()) === js([{ title: 'Gamma', body: 'Needs your permission: Allow Bash?' }]), js(read()))
    t.check('...the finished turn still plays its sound', (await sounds()).includes(ids.Beta + ':done'))

    // Mute Alpha from the palette (with Alpha on screen), then show another session.
    await ev(`document.querySelector('[data-session-card=${js(ids.Alpha)}]')?.click()`)
    await sleep(600)
    await ev('document.activeElement && document.activeElement.blur(); true')
    await key('K', 'KeyK', 75, APP_MOD | SHIFT)
    await waitFor(() => ev('!!document.querySelector("[cmdk-input]") || null'), 3000, 100)
    await app.send('Input.insertText', { text: 'Mute notifications' })
    await sleep(300)
    await key('Enter', 'Enter', 13)
    t.check('the palette mutes the session (saved on it)', (await waitFor(async () => ((await ev('window.api.getStore()')).data.sessions.find((s) => s.id === ids.Alpha).muted === true ? true : null), 4000, 150)) === true)
    t.check('its card shows the muted icon', (await waitFor(() => ev(`!!document.querySelector('[data-session-card=${js(ids.Alpha)}] [data-session-muted]') || null`), 3000, 150)) === true, await ev(`(() => { const n = document.querySelector('[data-session-card=${js(ids.Alpha)}]'); return n ? n.firstElementChild.outerHTML.slice(0, 1500) : 'no card' })()`))
    await ev(`document.querySelector('[data-session-card=${js(ids.Beta)}]')?.click()`)
    await sleep(600)
    await reset()
    await hook(ids.Alpha, 'Notification')
    await sleep(1200)
    t.check('a muted session gives no notice and no sound', read().length === 0 && !(await sounds()).some((s) => s.startsWith(ids.Alpha + ':')), js({ n: read(), s: await sounds() }))

    // Quiet hours around now (a real switch click, then the two times).
    await openSettings()
    await click('[data-quiet-hours]')
    await waitFor(() => ev(`!!document.querySelector('[data-quiet-start]') || null`), 3000, 150)
    const d = new Date()
    const hhmm = (dt) => `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
    const setTime = (sel, value) => ev(`(() => { const i = document.querySelector(${js(sel)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${js(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('blur', { bubbles: false })); i.focus(); i.blur(); return true })()`)
    await setTime('[data-quiet-start]', hhmm(new Date(d.getTime() - 60 * 60_000)))
    await setTime('[data-quiet-end]', hhmm(new Date(d.getTime() + 60 * 60_000)))
    const saved = await waitFor(async () => { const x = await tray(); return x.quietHoursEnabled && x.quietStart === hhmm(new Date(d.getTime() - 60 * 60_000)) && x.quietEnd === hhmm(new Date(d.getTime() + 60 * 60_000)) ? x : null }, 4000, 150)
    t.check('quiet hours are on with the two times saved', saved !== null, js(await tray()))
    t.check('Settings says "quiet now"', (await waitFor(() => ev(`!!document.querySelector('[data-quiet-now]') || null`), 3000, 150)) === true)
    await key('Escape', 'Escape', 27)
    await reset()
    await hook(ids.Gamma, 'Notification')
    await sleep(1200)
    t.check('during quiet hours: no notice and no sound', read().length === 0 && !(await sounds()).some((s) => s.startsWith(ids.Gamma + ':')), js({ n: read(), s: await sounds() }))
    await openSettings()
    await click('[data-quiet-sounds]')
    await waitFor(async () => ((await tray()).quietSilencesSounds === false ? true : null), 3000, 150)
    await key('Escape', 'Escape', 27)
    await reset()
    await hook(ids.Gamma, 'Notification')
    t.check('with "Also silence sounds" off, the sound plays but still no notice', (await waitFor(async () => ((await sounds()).includes(ids.Gamma + ':permission') ? true : null), 4000, 150)) === true && read().length === 0)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
