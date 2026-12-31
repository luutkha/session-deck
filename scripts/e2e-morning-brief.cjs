// D151 (#18): the morning brief in the built app, from local data only. A seeded store and timeline (finished turns,
// a turn stopped by the usage limit, a queued prompt): the brief opens by itself at start, lists them, a row opens
// its session and closing marks it seen; the next start shows nothing new; the palette shows the last 24 hours;
// "Show at start" off keeps it closed; Jarvis's morning_brief tool answers the same news in words.
// Run: npx electron-vite build && node scripts/e2e-morning-brief.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, APP_MOD } = require('./e2e-lib.cjs')

const PORT = 9543
const CTRL = 2
const SHIFT = 8
const H = 3_600_000
const js = (v) => JSON.stringify(v)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-brief-')))
  const userData = path.join(root, 'user-data')
  const work = path.join(root, 'work')
  fs.mkdirSync(userData)
  fs.mkdirSync(work)
  const now = Date.now()
  const session = (id, name, extra = {}) => ({ id, name, cwd: work, groupId: null, statusId: null, order: 0, createdAt: now - 48 * H, claudeArgs: [], agent: 'shell', ...extra })
  fs.writeFileSync(path.join(userData, 'sessiondeck-store.json'), JSON.stringify({
    version: 1, groups: [], statuses: [], groupOrder: [],
    sessions: [
      session('s-api', 'API work'),
      session('s-docs', 'Docs work'),
      session('s-q', 'Queue work', { agent: 'claude', queue: [{ id: 'q1', text: 'run the tests', addedAt: now - H }] })
    ]
  }))
  const turn = (sessionId, agoH, end, costUsd, prompt) => ({ id: `${sessionId}-${agoH}`, sessionId, prompt, startedAt: now - agoH * H - 60_000, endedAt: now - agoH * H, end, costUsd, neededYou: false })
  fs.writeFileSync(path.join(userData, 'sessiondeck-timeline.json'), JSON.stringify({ version: 1, turns: [
    turn('s-api', 3, 'finished', 1.25, 'Fix the login bug'), turn('s-api', 2, 'finished', 0.75, 'Add a test for it'),
    turn('s-docs', 5, 'limit', 0.5, 'Write the guide'), turn('s-api', 40, 'finished', 9, 'old work')
  ] }))
  let app
  try {
    app = await launchApp({ port: PORT, userData, startBrief: true })
    const ev = (e) => app.evaluate(e)
    const key = async (k, code, vk, modifiers = 0) => {
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(150)
    }
    const click = async (selector) => {
      const p = await waitFor(() => ev(`(() => { const n = document.querySelector(${js(selector)}); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 6000, 150)
      if (!p) throw new Error('not found: ' + selector)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
      await sleep(400)
    }
    const dialog = () => ev(`document.querySelector('[data-morning-brief]') ? document.querySelector('[data-morning-brief]').innerText : null`)
    const restart = async () => {
      await ev('window.api.quitApp()').catch(() => undefined)
      await waitFor(async () => { try { await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) }); return null } catch { return true } }, 20000, 300)
      app.kill()
      await sleep(800)
      app = await launchApp({ port: PORT, userData, startBrief: true })
    }

    const shown = await waitFor(dialog, 10000, 300)
    t.check('the brief opens by itself at start', shown !== null)
    const headline = await ev(`document.querySelector('[data-brief-headline]')?.innerText`)
    t.check('its headline counts what happened in the last 24 hours', headline === 'In the last 24 hours: 1 stopped, 1 finished work, 1 with queued prompts.', String(headline))
    t.check('Finished lists API work with 2 turns and the last prompt', (shown ?? '').includes('API work') && (shown ?? '').includes('2 turns · Add a test for it'))
    t.check('Stopped lists Docs work and why', (shown ?? '').includes('Docs work') && (shown ?? '').includes('Hit the usage limit'))
    t.check('Queued prompts lists Queue work', (shown ?? '').includes('Queue work') && (shown ?? '').includes('1 waiting'))
    t.check('the cost line counts this window only ($2.50) and today', ((await ev(`document.querySelector('[data-brief-cost]')?.innerText`)) ?? '').startsWith('Cost in this time $2.50'))
    t.check('...and the 40-hour-old turn is left out', !(shown ?? '').includes('old work'))
    await click('[data-brief-row="s-api"]')
    t.check('a row opens its session and closes the brief', (await waitFor(async () => ((await dialog()) === null && (await ev(`document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-tab-id')`)) === 's-api' ? true : null), 5000, 200)) === true)
    t.check('closing marks it seen (morning-brief.json)', (await waitFor(() => (fs.existsSync(path.join(userData, 'morning-brief.json')) ? true : null), 3000, 150)) === true)

    // Jarvis's tool, over the MCP endpoint.
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
    const res = await (await fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'morning_brief', arguments: {} } }) })).json()
    const text = res.result?.content?.[0]?.text ?? ''
    t.check('Jarvis morning_brief answers the news in words', text.startsWith('Morning brief, the last 24 hours:') && text.includes('"Docs work" (hit the usage limit)') && text.includes('"API work" 2 turn(s)'), text.slice(0, 200))

    await restart()
    await sleep(4000)
    t.check('the next start shows no brief (nothing new since it was seen)', (await dialog()) === null)

    await ev('document.activeElement && document.activeElement.blur(); true')
    await key('K', 'KeyK', 75, APP_MOD | SHIFT)
    await waitFor(() => ev('!!document.querySelector("[cmdk-input]") || null'), 3000, 100)
    await app.send('Input.insertText', { text: 'morning brief' })
    await sleep(300)
    await key('Enter', 'Enter', 13)
    const onDemand = await waitFor(dialog, 5000, 200)
    t.check('the palette shows the brief of the last 24 hours on demand', !!onDemand && onDemand.includes('API work'))
    await click('[data-brief-at-start]')
    t.check('"Show at start" can be turned off', (await ev(`localStorage.getItem('sessiondeck.brief.atStart')`)) === '0')
    await key('Escape', 'Escape', 27)
    fs.rmSync(path.join(userData, 'morning-brief.json'), { force: true })
    await restart()
    await sleep(4000)
    t.check('...and then the brief stays closed at start even with news', (await dialog()) === null)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
