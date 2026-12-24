// D123 (#22): after a crash the app says what was running and offers to restore it. The built app is killed (SIGKILL /
// taskkill /F: no clean quit) while two Shell sessions run, then started again on the same data:
// 1) Resume on launch OFF: the notice lists both, nothing runs yet, Restore starts both; a clean quit after that
//    leaves no notice at the next start.
// 2) Resume on launch ON: after another kill the notice only says they were started again (no Restore) and they run.
// Run: npx electron-vite build && node scripts/e2e-crash-restore.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9533
const js = (value) => JSON.stringify(value)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-crash-')))
  const userData = path.join(root, 'userdata')
  const work = path.join(root, 'work')
  fs.mkdirSync(userData)
  fs.mkdirSync(work)
  let app
  const runningIds = async (a) => (await a.evaluate('window.api.getStore()')).runtime.filter((r) => r.run === 'running' && r.sleeping !== true).map((r) => r.sessionId)
  const notice = (a) => a.evaluate(`(() => { const n = document.querySelector('[data-crash-notice]'); return n ? { text: n.innerText, restore: !!n.querySelector('[data-crash-restore]') } : null })()`)
  try {
    // ---- run 1: two running Shell sessions, Resume on launch off, then a hard kill
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    await app.evaluate(`window.api.updateSettings({ launch: { resumeRunning: false } })`)
    const a = await app.evaluate(`window.api.createSession({ cwd: ${js(work)}, name: 'crash alpha', agent: 'shell' })`)
    const b = await app.evaluate(`window.api.createSession({ cwd: ${js(work)}, name: 'crash beta', agent: 'shell' })`)
    for (const s of [a, b]) {
      await app.evaluate(`document.querySelector('[data-session-card=${js(s.id)}]')?.click()`)
      await waitFor(async () => ((await runningIds(app)).includes(s.id) ? true : null), 15000, 300)
    }
    t.check('run 1: both Shell sessions run', (await runningIds(app)).length === 2)
    t.check('run 1: a clean first start shows no crash notice', (await notice(app)) === null)
    await sleep(2000) // the resume list is saved 1 s after a run change
    app.kill()
    app = null
    await sleep(1500)

    // ---- run 2: the notice, nothing running, Restore
    app = await launchApp({ port: PORT, userData })
    const shown = await waitFor(() => notice(app), 10000, 300)
    t.check('run 2: the notice says the app did not close properly', !!shown && /did not close properly/.test(shown.text), js(shown))
    t.check('...and names both sessions', !!shown && /crash alpha/.test(shown.text) && /crash beta/.test(shown.text))
    t.check('...and offers Restore (Resume on launch is off)', !!shown && shown.restore === true)
    await sleep(1500)
    t.check('nothing was started yet', (await runningIds(app)).length === 0, js(await runningIds(app)))
    await app.evaluate(`document.querySelector('[data-crash-restore]').click()`)
    const restored = await waitFor(async () => { const r = await runningIds(app); return r.length === 2 ? r : null }, 15000, 300)
    t.check('Restore starts both again', !!restored)
    t.check('...and the notice goes away', (await waitFor(async () => ((await notice(app)) === null ? true : null), 5000, 200)) === true)
    await sleep(1500)
    await app.evaluate('window.api.quitApp()').catch(() => undefined)
    await waitFor(async () => { try { await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) }); return null } catch { return true } }, 20000, 300)
    app.kill()
    app = null
    await sleep(800)

    // ---- run 3: after a clean quit, no notice; switch Resume on launch on and kill again
    app = await launchApp({ port: PORT, userData })
    await sleep(2500)
    t.check('run 3: after a clean quit there is no notice', (await notice(app)) === null, js(await notice(app)))
    await app.evaluate(`window.api.updateSettings({ launch: { resumeRunning: true } })`)
    for (const s of [a, b]) {
      await app.evaluate(`document.querySelector('[data-session-card=${js(s.id)}]')?.click()`)
      await waitFor(async () => ((await runningIds(app)).includes(s.id) ? true : null), 15000, 300)
    }
    await sleep(2000)
    app.kill()
    app = null
    await sleep(1500)

    // ---- run 4: Resume on launch restarted them; the notice only says so
    app = await launchApp({ port: PORT, userData })
    const told = await waitFor(() => notice(app), 10000, 300)
    t.check('run 4: the notice says they were started again', !!told && /started again/.test(told.text), js(told))
    t.check('...with no Restore button', !!told && told.restore === false)
    const back = await waitFor(async () => { const r = await runningIds(app); return r.length === 2 ? r : null }, 20000, 400)
    t.check('...and both run again by themselves', !!back)
    await app.evaluate(`document.querySelector('[data-crash-dismiss]').click()`)
    t.check('Dismiss hides it', (await waitFor(async () => ((await notice(app)) === null ? true : null), 3000, 200)) === true)
    t.check('...for this run (main forgets the report)', (await app.evaluate('window.api.getCrashReport()')) === null)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
