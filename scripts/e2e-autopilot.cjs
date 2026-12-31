// E2E (D30): quota autopilot. Fake plan usage is posted to the real hook server's statusLine endpoint (the request
// Claude Code makes every turn). Idle OpenCode sessions are used because they never report plan usage themselves.
// 1) ask mode: critical toast -> real click "Sleep N idle sessions" -> only the idle one sleeps (busy + Keep awake
//    stay), held chip shows; the reset timer fires at resets_at with no further usage update -> "Wake" -> it runs.
// 2) automatic mode: a new window at 97% sleeps it by itself, and the reset wakes it by itself.
// 3) weekly critical (99%) follows the same critical policy: the idle session sleeps with NO click, the five-hour
//    reset still wakes it, and a weekly reset arriving inside the five-hour dedup window is still delivered.
// Takes ~4 min. Run: node scripts/e2e-autopilot.cjs   (E2E_SHOT_DIR=<dir> saves screenshots)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, installIdleAgents } = require('./e2e-lib.cjs')

// The OpenCode sessions here only need to run idle: a fake on PATH, never the real CLI (D151).
installIdleAgents(['opencode'])

const RESET_IN_SEC = 50

async function main() {
  const t = makeChecker()
  let app
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-autopilot-'))
  const endpointFile = path.join(root, 'endpoint.json')
  process.env.SESSIONDECK_E2E_ENDPOINT_FILE = endpointFile
  try {
    const proj = path.join(root, 'proj')
    fs.mkdirSync(proj)
    app = await launchApp({ port: 9494 })
    await sleep(1200)
    const js = (value) => JSON.stringify(value)
    const mk = (name) => app.evaluate(`window.api.createSession({ cwd: ${js(proj)}, name: ${js(name)}, agent: 'opencode' })`)
    const idle = await mk('idle-one')
    const busy = await mk('busy-one')
    const kept = await mk('kept-one')
    await app.evaluate(`window.api.setKeepAwake(${js(kept.id)}, true)`)
    const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'))
    const post = async (url, body) => (await fetch(`http://127.0.0.1:${endpoint.port}${url}`, {
      method: 'POST', headers: { 'x-token': endpoint.token, 'content-type': 'application/json' }, body: JSON.stringify(body)
    })).status
    const usage = (percent, resetsAt) => post(`/statusline/${encodeURIComponent(busy.id)}`, {
      rate_limits: { five_hour: { used_percentage: percent, resets_at: resetsAt }, seven_day: { used_percentage: 10, resets_at: resetsAt + 86400 } }
    })
    const runtimeOf = async (id) => (await app.evaluate('window.api.getStore()')).runtime.find((r) => r.sessionId === id)
    const running = async (id) => { const r = await runtimeOf(id); return r?.run === 'running' && r.sleeping !== true }
    const asleep = async (id) => (await runtimeOf(id))?.sleeping === true
    const toastButton = (kind) => `document.querySelector('[data-quota-action=${kind}]')`
    const shot = async (name) => {
      if (!process.env.E2E_SHOT_DIR) return
      const r = await app.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, name + '.png'), Buffer.from(r.result.data, 'base64'))
    }

    // Start all three (activating each starts its process), then make one busy.
    for (const s of [idle, busy, kept]) {
      await app.evaluate(`[...document.querySelectorAll('[role=treeitem][data-session-card]')].find((n) => n.innerText.includes(${js(s.name)}))?.click()`)
      await waitFor(() => running(s.id), 20000, 400)
    }
    await post(`/hook/${encodeURIComponent(busy.id)}/UserPromptSubmit`, { prompt: 'long job' })
    await sleep(500)
    t.check('three sessions running, one of them working', (await running(idle.id)) && (await running(busy.id)) && (await running(kept.id)) && (await runtimeOf(busy.id))?.activity === 'working')

    // ---------- 1) ask mode (explicit: D33 made the shipped defaults hands-off)
    await app.evaluate(`window.api.updateSettings({ quota: { criticalAction: 'ask', resetAction: 'ask' } })`)
    const resetA = Math.floor(Date.now() / 1000) + RESET_IN_SEC
    t.check('a statusLine with 96% is accepted', (await usage(96, resetA)) === 204)
    const offer = await waitFor(() => app.evaluate(`${toastButton('sleep')}?.innerText ?? null`), 8000, 200)
    t.check('the critical toast offers "Sleep 1 idle session"', !!offer && /Sleep 1 idle session/.test(offer), String(offer))
    await shot('autopilot-critical-toast')
    await app.evaluate(`${toastButton('sleep')}.click()`)
    const slept = await waitFor(() => asleep(idle.id), 8000, 300)
    t.check('clicking it sleeps the idle session', !!slept)
    t.check('the working session is not interrupted', await running(busy.id))
    t.check('the Keep-awake session keeps running', await running(kept.id))
    const state = await app.evaluate('window.api.getQuotaAutopilot()')
    t.check('autopilot holds it for the reset', state.sleptForQuota.includes(idle.id) && state.resetsAt === resetA, js(state))
    const chip = await waitFor(() => app.evaluate('document.querySelector("[data-quota-held]")?.innerText ?? null'), 4000, 200)
    t.check('the status bar shows "1 waiting for reset"', !!chip && chip.includes('1 waiting for reset'), String(chip))

    // The reset arrives by the clock alone: no further statusLine is posted.
    const wakeOffer = await waitFor(() => app.evaluate(`${toastButton('wake')}?.innerText ?? null`), (RESET_IN_SEC + 20) * 1000, 1000)
    t.check('at the reset time a toast offers "Wake 1 session" (no usage update needed)', !!wakeOffer && /Wake 1 session/.test(wakeOffer), String(wakeOffer))
    t.check('it has the "continue" checkbox', await app.evaluate('!!document.querySelector("[data-quota-continue]")'))
    await shot('autopilot-reset-toast')
    await app.evaluate(`${toastButton('wake')}.click()`)
    const woke = await waitFor(() => running(idle.id), 20000, 400)
    t.check('clicking Wake starts the session again', !!woke)
    const active = await app.evaluate(`document.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-tab-id') ?? null`)
    t.check('waking does not switch the session on screen', active === kept.id, String(active))
    const cleared = await app.evaluate('window.api.getQuotaAutopilot()')
    t.check('nothing is held any more and the chip is gone', cleared.sleptForQuota.length === 0 && !(await app.evaluate('!!document.querySelector("[data-quota-held]")')), js(cleared))

    // ---------- 2) automatic mode
    await app.evaluate(`window.api.updateSettings({ quota: { criticalAction: 'sleep', resetAction: 'wake' } })`)
    const resetB = Math.floor(Date.now() / 1000) + RESET_IN_SEC
    await usage(97, resetB)
    const autoSlept = await waitFor(() => asleep(idle.id), 8000, 300)
    t.check('automatic: a new window at 97% sleeps the idle session by itself', !!autoSlept)
    t.check('automatic: busy and Keep-awake still run', (await running(busy.id)) && (await running(kept.id)))
    const autoWoke = await waitFor(() => running(idle.id), (RESET_IN_SEC + 25) * 1000, 1000)
    t.check('automatic: the reset wakes it by itself', !!autoWoke)
    const info = await app.evaluate('[...document.querySelectorAll("[aria-label=\'Quota alerts\'] [role=status]")].map((n) => n.innerText).join(" | ")')
    t.check('automatic: a toast says it woke the session', /Woke 1 session/.test(info), info)

    // ---------- 3) weekly critical gets the same critical policy
    const resetC = Math.floor(Date.now() / 1000) + 40
    const weeklyResets = Math.floor(Date.now() / 1000) + 6 * 86400
    const postBoth = (fivePercent, fiveReset, weekPercent, weekReset) => post(`/statusline/${encodeURIComponent(busy.id)}`, {
      rate_limits: {
        five_hour: { used_percentage: fivePercent, resets_at: fiveReset },
        seven_day: { used_percentage: weekPercent, resets_at: weekReset }
      }
    })
    t.check('a statusLine with the WEEKLY window at 99% is accepted', (await postBoth(20, resetC, 99, weeklyResets)) === 204)
    const weekSlept = await waitFor(() => asleep(idle.id), 8000, 300)
    t.check('weekly critical sleeps the idle session with no click', !!weekSlept)
    t.check('weekly critical leaves busy and Keep-awake running', (await running(busy.id)) && (await running(kept.id)))
    const weekState = await app.evaluate('window.api.getQuotaAutopilot()')
    t.check('the weekly sleep is held until the five-hour reset', weekState.sleptForQuota.includes(idle.id) && weekState.resetsAt === resetC, js(weekState))
    const weekToast = await app.evaluate('[...document.querySelectorAll("[aria-label=\'Quota alerts\'] [role=status]")].map((n) => n.innerText).join(" | ")')
    t.check('a toast names the weekly critical and the slept session', /Weekly usage is at 99%/.test(weekToast) && /Slept 1 idle session/.test(weekToast), weekToast)
    await shot('autopilot-weekly-critical')

    // The reset timer (not a usage update) wakes it, then the dedup window of that five-hour reset is open.
    const weekWoke = await waitFor(() => running(idle.id), 70_000, 1000)
    t.check('the five-hour reset still wakes the weekly-held session', !!weekWoke)
    const weeklyNext = weeklyResets + 7 * 86400
    t.check('a fresh weekly window is accepted', (await postBoth(20, Math.floor(Date.now() / 1000) + 3600, 2, weeklyNext)) === 204)
    const resetToast = await waitFor(async () => {
      const text = await app.evaluate('[...document.querySelectorAll("[aria-label=\'Quota alerts\'] [role=status]")].map((n) => n.innerText).join(" | ")')
      return /Weekly window reset/.test(text) ? text : null
    }, 8000, 300)
    t.check('a weekly reset inside the 5-hour dedup window is still notified', !!resetToast, String(resetToast))
    const afterWeekly = await app.evaluate('window.api.getQuotaAutopilot()')
    t.check('the weekly reset only notifies: nothing is held or woke', afterWeekly.sleptForQuota.length === 0 && afterWeekly.stoppedAtLimit.length === 0, js(afterWeekly))
    t.check('the session keeps running after the weekly reset', await running(idle.id))
  } catch (error) {
    t.check('run completed without exception', false, String((error && error.message) || error))
  } finally {
    t.summary()
    if (app) app.kill()
  }
}
main()
