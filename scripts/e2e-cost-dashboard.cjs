// D151 (#13): the cost dashboard in the built app. A seeded store (a Claude session in /api with a saved transcript in
// a temp CLAUDE_CONFIG_DIR, an OpenCode session in /web) and timeline; real key presses and clicks. Checks: the 7/14/30
// day range changes the chart and is remembered; the tokens tile, chart and per-session column add up the transcript
// (one count per reply even when Claude wrote it on several lines); the Agent, Folder and Model views group right.
// Never reads the real ~/.claude. Run: npx electron-vite build && node scripts/e2e-cost-dashboard.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, APP_MOD } = require('./e2e-lib.cjs')

const PORT = 9542
const CTRL = 2
const SHIFT = 8
const js = (v) => JSON.stringify(v)

function dayAt(daysAgo, hour) {
  const d = new Date()
  d.setHours(hour, 0, 0, 0)
  d.setDate(d.getDate() - daysAgo)
  return d.getTime()
}

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-costdash-')))
  const userData = path.join(root, 'user-data')
  const claudeDir = path.join(root, 'claude')
  const api = path.join(root, 'api')
  const web = path.join(root, 'web')
  for (const d of [userData, claudeDir, api, web, path.join(claudeDir, 'projects', 'api')]) fs.mkdirSync(d, { recursive: true })
  const session = (id, name, cwd, agent, extra = {}) => ({ id, name, cwd, groupId: null, statusId: null, order: 0, createdAt: dayAt(20, 9), claudeArgs: [], agent, ...extra })
  fs.writeFileSync(path.join(userData, 'sessiondeck-store.json'), JSON.stringify({
    version: 1, groups: [], statuses: [], groupOrder: [],
    sessions: [session('s-api', 'API work', api, 'claude', { claudeSessionId: '1b2c3d4e-0000-4000-8000-00000000a001' }), session('s-web', 'Web work', web, 'opencode')]
  }))
  const turn = (sessionId, daysAgo, costUsd) => ({ id: `${sessionId}-${daysAgo}`, sessionId, prompt: 'seeded', startedAt: dayAt(daysAgo, 11), endedAt: dayAt(daysAgo, 11) + 60000, end: 'finished', costUsd, neededYou: false })
  fs.writeFileSync(path.join(userData, 'sessiondeck-timeline.json'), JSON.stringify({ version: 1, turns: [turn('s-api', 0, 3), turn('s-api', 9, 1), turn('s-web', 1, 2)] }))
  const reply = (id, daysAgo, usage, model = 'claude-opus-5-5') => JSON.stringify({ type: 'assistant', timestamp: new Date(daysAgo === 0 ? Date.now() - 5 * 60_000 : dayAt(daysAgo, 10)).toISOString(), message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'x' }], usage } })
  fs.writeFileSync(path.join(claudeDir, 'projects', 'api', '1b2c3d4e-0000-4000-8000-00000000a001.jsonl'), [
    reply('m1', 0, { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 7000, cache_creation_input_tokens: 0 }),
    reply('m1', 0, { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 7000, cache_creation_input_tokens: 0 }),
    reply('m2', 2, { input_tokens: 500, output_tokens: 500 }, 'claude-sonnet-5-5'),
    reply('m3', 20, { input_tokens: 99999, output_tokens: 99999 })
  ].join('\n') + '\n')
  process.env.CLAUDE_CONFIG_DIR = claudeDir
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (e) => app.evaluate(e)
    const key = async (k, code, vk, modifiers = 0) => {
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(150)
    }
    const click = async (selector) => {
      const p = await waitFor(() => ev(`(() => { const n = document.querySelector(${js(selector)}); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 6000, 200)
      if (!p) throw new Error('not found: ' + selector)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await app.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
      await sleep(400)
    }
    const openReport = async () => {
      await ev('document.activeElement && document.activeElement.blur(); true')
      await key('K', 'KeyK', 75, APP_MOD | SHIFT)
      await waitFor(() => ev('!!document.querySelector("[cmdk-input]") || null'), 3000, 100)
      await app.send('Input.insertText', { text: 'cost report' })
      await sleep(300)
      await key('Enter', 'Enter', 13)
      return waitFor(() => ev('!!document.querySelector("[data-cost-dialog]") || null'), 5000, 200)
    }
    const bars = (name) => ev(`document.querySelectorAll('[data-chart=${js(name)}] [data-cost-day]').length`)
    const tile = (label) => ev(`document.querySelector('[data-cost-tile=${js(label)}] span:last-child')?.innerText ?? null`)

    t.check('the palette opens the cost dashboard', (await openReport()) === true)
    t.check('it is titled Cost and tokens', (await ev(`document.querySelector('[data-cost-dialog] h2')?.innerText`)) === 'Cost and tokens')
    t.check('the chart shows 14 days by default', (await bars('cost')) === 14)
    await click('[data-segment="range:7"]')
    t.check('7 days shows 7 bars', (await waitFor(async () => ((await bars('cost')) === 7 ? true : null), 3000, 150)) === true)
    await click('[data-segment="range:30"]')
    t.check('30 days shows 30 bars', (await waitFor(async () => ((await bars('cost')) === 30 ? true : null), 3000, 150)) === true, String(await bars('cost')))
    const tokens30 = await waitFor(async () => { const v = await tile('tokens'); return v !== null && v !== '0' ? v : null }, 8000, 300)
    t.check('the tokens tile counts each reply once (30 days: 10k + 1k + 200k)', tokens30 === '211k', String(tokens30))
    await click('[data-segment="range:7"]')
    const tokens7 = await waitFor(async () => ((await tile('tokens')) === '11.0k' ? true : null), 8000, 300)
    t.check('...and 7 days leaves the 20-day-old reply out (11.0k)', tokens7 === true, String(await tile('tokens')))
    t.check('the tokens chart has a bar per day', (await bars('tokens')) === 7)
    const apiRow = await ev(`[...document.querySelectorAll('[data-cost-row="API work"] td')].map((c) => c.innerText.trim())`)
    t.check('the session table has a tokens column (API work 11.0k)', apiRow[apiRow.length - 1] === '11.0k', js(apiRow))
    const webRow = await ev(`[...document.querySelectorAll('[data-cost-row="Web work"] td')].map((c) => c.innerText.trim())`)
    t.check('an OpenCode session has no Claude tokens', webRow[webRow.length - 1] === '0', js(webRow))

    await click('[data-segment="breakdown:agent"]')
    const agents = await waitFor(async () => { const a = await ev(`[...document.querySelectorAll('[data-cost-group]')].map((n) => n.innerText.replace(/\\s+/g, ' ').trim())`); return a.length > 0 ? a : null }, 3000, 150)
    t.check('By agent (7 days): Claude Code $3.00 then OpenCode $2.00', js(agents) === js(['Claude Code $3.00 1 session', 'OpenCode $2.00 1 session']), js(agents))
    await click('[data-segment="breakdown:folder"]')
    const folders = await ev(`[...document.querySelectorAll('[data-cost-group]')].map((n) => n.getAttribute('data-cost-group'))`)
    t.check('By folder groups by the folder name', js(folders) === js(['api', 'web']), js(folders))
    await click('[data-segment="breakdown:model"]')
    const models = await waitFor(async () => { const m = await ev(`[...document.querySelectorAll('[data-token-model]')].map((n) => n.getAttribute('data-token-model'))`); return m.length > 0 ? m : null }, 3000, 150)
    t.check('By model lists the Claude models, the busiest first', js(models) === js(['claude-opus-5-5', 'claude-sonnet-5-5']), js(models))

    // The range is remembered for next time.
    await key('Escape', 'Escape', 27)
    await sleep(400)
    await openReport()
    t.check('the chosen range is remembered', (await bars('cost')) === 7)
    if (process.env.E2E_SHOT_DIR) {
      const shot = await app.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, 'cost-dashboard.png'), Buffer.from(shot.result.data, 'base64'))
    }
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
