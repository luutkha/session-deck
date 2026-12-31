// D156: the hold-G quick-prompt wheel in the built app, by real key and mouse events (CDP). A fake Claude CLI (first on
// PATH; it records what is typed into it, never the real CLI or ~/.claude) runs in one session.
//   - a tap of g types g; fast "gi" keeps its order; Shift+G is a plain G
//   - holding g opens the wheel at the mouse (no g typed), pointing picks a slot, letting go sends it
//   - "Send and run" types it with Enter; "Put in the input only" types it without Enter
//   - Esc cancels, 1..8 pick a slot, the off switch makes g a plain key again (key repeat works)
//   - Settings > Quick prompts (opened through Jarvis's open_dialog page) lists the prompts and saves the switch
// Run: npx electron-vite build && node scripts/e2e-quick-prompts.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, writeShim } = require('./e2e-lib.cjs')

const PORT = 9557
const js = (v) => JSON.stringify(v)
const KEY = 'sessiondeck.quickprompts.v1'

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-qp-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const proj = path.join(root, 'proj')
  fs.mkdirSync(proj)
  const typed = path.join(root, 'typed.txt')
  fs.writeFileSync(path.join(bin, 'fake-claude.js'), [
    `const fs = require('node:fs')`,
    // Raw mode, like the real TUI: each key arrives on its own (cooked mode would hold letters until Enter).
    `if (process.stdin.isTTY) process.stdin.setRawMode(true)`,
    `process.stdout.write('fake claude ready\\r\\n> ')`,
    `process.stdin.on('data', (d) => fs.appendFileSync(${js(typed)}, d))`,
    `process.stdin.resume()`,
    `setInterval(() => {}, 1 << 30)`
  ].join('\n'))
  writeShim(bin, 'claude', 'fake-claude.js')
  process.env.PATH = bin + path.delimiter + (process.env.PATH ?? '')
  const typedText = () => { try { return fs.readFileSync(typed, 'utf8') } catch { return '' } }
  const clearTyped = () => fs.writeFileSync(typed, '')

  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (e) => app.evaluate(e)
    const prefs = (value) => ev(`localStorage.setItem(${js(KEY)}, ${js(JSON.stringify(value))})`)
    const PROMPTS = [
      { id: 'a', label: 'Alpha', text: 'ALPHA-RUN', mode: 'run' },
      { id: 'b', label: 'Beta', text: 'BETA-INSERT', mode: 'insert' },
      { id: 'c', label: 'Gamma', text: 'GAMMA-DEFAULT', mode: null }
    ]
    await prefs({ holdG: true, defaultMode: 'run', prompts: PROMPTS })

    const s = await ev(`window.api.createSession({ cwd: ${js(proj)}, name: 'qp claude', agent: 'claude' })`)
    await sleep(1200)
    await ev(`[...document.querySelectorAll('[role="treeitem"][data-session-card]')].find((n) => n.innerText.includes('qp claude')).click()`)
    await waitFor(async () => ((await ev(`window.api.ptyReplay(${js(s.id)})`)).data.includes('fake claude ready') ? true : null), 15000, 300)
    await waitFor(() => ev('!!document.querySelector(".terminal-pane__viewport[data-session-id] .xterm-screen")'), 15000, 300)
    await sleep(600)
    const center = await ev(`(() => { const r = document.querySelector('.terminal-pane__viewport[data-session-id=${js(s.id)}] .xterm-screen').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    const mouse = async (type, p) => app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    await mouse('mouseMoved', center)
    await mouse('mousePressed', center)
    await mouse('mouseReleased', center)
    await sleep(300)

    const VK = { g: 71, i: 73, Escape: 27, 1: 49 }
    const down = (key, extra = {}) => app.send('Input.dispatchKeyEvent', {
      type: key.length === 1 ? 'keyDown' : 'rawKeyDown', key, code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : key,
      windowsVirtualKeyCode: VK[key.toLowerCase()] ?? VK[key], ...(key.length === 1 ? { text: key, unmodifiedText: key.toLowerCase() } : {}), ...extra
    })
    const up = (key, extra = {}) => app.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key, code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : key,
      windowsVirtualKeyCode: VK[key.toLowerCase()] ?? VK[key], ...extra
    })
    const wheelOpen = () => ev(`!!document.querySelector('[data-quick-wheel]')`)

    // 1. A tap types g, and the wheel never shows.
    clearTyped()
    await down('g'); await sleep(40); await up('g')
    const tapped = await waitFor(() => (typedText().includes('g') ? typedText() : null), 5000, 100)
    t.check('a tap of g types g', tapped === 'g', js(typedText()))
    t.check('...and no wheel opened', (await wheelOpen()) === false)

    // 2. Fast typing: g down, i down, g up, i up = "gi" in that order.
    clearTyped()
    await down('g'); await down('i'); await up('g'); await up('i')
    const gi = await waitFor(() => (typedText().length >= 2 ? typedText() : null), 5000, 100)
    t.check('fast "gi" keeps its order', gi === 'gi', js(typedText()))

    // 3. Shift+G is a plain capital G (never a hold).
    clearTyped()
    await down('G', { modifiers: 8 }); await sleep(400)
    t.check('Shift+G held does not open the wheel', (await wheelOpen()) === false)
    await up('G', { modifiers: 8 })
    t.check('...and types G', (await waitFor(() => (typedText().includes('G') ? typedText() : null), 5000, 100)) === 'G', js(typedText()))

    // 4. Hold g: the wheel opens at the mouse for this session; no g is typed.
    clearTyped()
    await down('g')
    for (let i = 0; i < 4; i++) { await sleep(90); await down('g', { autoRepeat: true }) }
    const opened = await waitFor(() => ev(`document.querySelector('[data-quick-wheel]')?.getAttribute('data-quick-wheel-target') ?? null`), 3000, 50)
    t.check('holding g opens the wheel for the pane under the mouse', opened === s.id, String(opened))
    const wedges = await ev(`document.querySelectorAll('svg path[data-quick-slot]').length`)
    t.check('...as a ring of 8 wedges', wedges === 8, String(wedges))
    const slots = await ev(`[...document.querySelectorAll('[data-quick-slot-label]')].map((n) => n.innerText.replace(/\\s+/g, ' ').trim())`)
    t.check('...the saved prompts in order, the other 5 empty', slots.length === 8 && slots[0].includes('Alpha') && slots[1].includes('Beta') && slots[2].includes('Gamma') && slots.slice(3).every((s) => s.includes('Empty')), js(slots))
    t.check('...and no g was typed while holding', typedText() === '', js(typedText()))

    // 5. Point up (slot 0 = Alpha, run) and let go: typed with Enter.
    await mouse('mouseMoved', { x: center.x, y: center.y - 90 })
    await sleep(100)
    const active = await ev(`document.querySelector('[data-quick-slot-active]')?.getAttribute('data-quick-slot') ?? null`)
    t.check('pointing up highlights slot 1 (Alpha)', active === '0', String(active))
    if (process.env.QP_SHOT) {
      const shot = await app.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(process.env.QP_SHOT, Buffer.from(shot.result.data, 'base64'))
    }
    await up('g')
    await sleep(150)
    t.check('letting go closes the wheel', (await wheelOpen()) === false)
    const ran = await waitFor(() => (/ALPHA-RUN[\r\n]/.test(typedText()) ? typedText() : null), 30000, 200)
    t.check('Send and run types the prompt and presses Enter', ran !== null && /ALPHA-RUN[\r\n]/.test(ran) && !ran.startsWith('g'), js(typedText()))
    await waitFor(() => ev(`document.querySelector('[data-toast]')?.innerText ?? null`), 30000, 200)
    t.check('a note says where it went', /Alpha/.test(String(await ev(`[...document.querySelectorAll('[data-toast]')].map((n) => n.innerText).join(' | ')`))))

    // 6. Insert: Beta is wedge 2 (upper right); its text arrives with no Enter.
    await sleep(600)
    clearTyped()
    await mouse('mouseMoved', center)
    await down('g')
    await waitFor(() => wheelOpen().then((o) => o || null), 3000, 50)
    const beta = await ev(`(() => { const r = document.querySelector('[data-quick-slot-label="1"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    await mouse('mouseMoved', beta)
    await sleep(100)
    t.check('pointing at Beta highlights it', (await ev(`document.querySelector('[data-quick-slot-active]')?.getAttribute('data-quick-slot') ?? null`)) === '1')
    await up('g')
    const inserted = await waitFor(() => (typedText().includes('BETA-INSERT') ? typedText() : null), 5000, 100)
    await sleep(800)
    t.check('Put in the input only types the prompt without Enter', inserted !== null && typedText() === 'BETA-INSERT', js(typedText()))

    // 6b. An empty wedge (5, straight down) picks nothing.
    clearTyped()
    await mouse('mouseMoved', center)
    await down('g')
    await waitFor(() => wheelOpen().then((o) => o || null), 3000, 50)
    await mouse('mouseMoved', { x: center.x, y: center.y + 100 })
    await sleep(100)
    t.check('pointing down highlights empty wedge 5', (await ev(`document.querySelector('[data-quick-slot-active]')?.getAttribute('data-quick-slot') ?? null`)) === '4')
    await up('g')
    await sleep(800)
    t.check('...and letting go there sends nothing', (await wheelOpen()) === false && typedText() === '', js(typedText()))

    // 7. Esc cancels: nothing typed.
    clearTyped()
    await down('g')
    await waitFor(() => wheelOpen().then((o) => o || null), 3000, 50)
    await down('Escape'); await up('Escape')
    await sleep(100)
    t.check('Esc closes the wheel', (await wheelOpen()) === false)
    await up('g')
    await sleep(600)
    t.check('...and sends nothing', typedText() === '', js(typedText()))

    // 8. 1..8 pick a slot by number (3 = Gamma, default mode = run).
    clearTyped()
    await down('g')
    await waitFor(() => wheelOpen().then((o) => o || null), 3000, 50)
    await down('3', { text: '3', unmodifiedText: '3' }); await up('3')
    await up('g')
    const gamma = await waitFor(() => (/GAMMA-DEFAULT[\r\n]/.test(typedText()) ? typedText() : null), 30000, 200)
    t.check('pressing 3 sends the third prompt in the default mode (run)', gamma !== null && /GAMMA-DEFAULT[\r\n]/.test(gamma), js(typedText()))

    // 9. Settings > Quick prompts through Jarvis's open_dialog page; the switch turns hold-G off.
    await sleep(600)
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
    await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_dialog', arguments: { name: 'settings', page: 'quickPrompts' } } }) })
    const rows = await waitFor(async () => { const n = await ev(`document.querySelectorAll('[data-quick-prompt-row]').length`); return n > 0 ? n : null }, 10000, 200)
    t.check('Settings > Quick prompts lists the 3 prompts', rows === 3, String(rows))
    await ev(`document.querySelector('[data-quick-prompts-hold-g]').click()`)
    await sleep(200)
    const saved = JSON.parse(await ev(`localStorage.getItem(${js(KEY)})`))
    t.check('the switch saves hold-G off', saved.holdG === false && saved.prompts.length === 3, JSON.stringify(saved).slice(0, 120))
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor(() => ev(`!document.querySelector('[data-quick-prompts-section]')`).then((v) => v || null), 5000, 200)
    await mouse('mousePressed', center)
    await mouse('mouseReleased', center)
    await sleep(300)

    // 10. Off: holding g repeats g like any key.
    clearTyped()
    await down('g')
    for (let i = 0; i < 4; i++) { await sleep(90); await down('g', { autoRepeat: true }) }
    await sleep(100)
    t.check('with the switch off, holding g opens no wheel', (await wheelOpen()) === false)
    await up('g')
    const repeated = await waitFor(() => (typedText().length >= 5 ? typedText() : null), 5000, 100)
    t.check('...and key repeat types g each time', repeated === 'ggggg', js(typedText()))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
