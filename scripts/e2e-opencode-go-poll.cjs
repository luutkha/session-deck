// E2E (D140): the app itself polls the OpenCode Go allowance while an OpenCode session is open. A local server
// stands in for opencode.ai (SESSIONDECK_E2E_PROVIDER_USAGE_ORIGIN, loopback only) and a fake OPENCODE_API_KEY is the
// credential; any other bearer (for example this machine's real Console login) gets 401, so the run is deterministic.
// 1) open an OpenCode session -> Go bars arrive with all three windows, monthly at 100% even though "rate-limited"
// 2) Settings status says "OpenCode Go: usage shown"; the request carried the fake key and nothing leaked to the UI
// 3) the server now answers EntitlementError -> manual refresh -> bar gone, status "no OpenCode Go plan"
// 4) close the session -> polling stops and the Go status line goes away
// Run: node scripts/e2e-opencode-go-poll.cjs
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9491
const FAKE_KEY = 'sk-e2e-go-fake-key-0001'
const js = (v) => JSON.stringify(v)
const USAGE = {
  usage: {
    rolling: { status: 'ok', percent: 12, resetsAt: new Date(Date.now() + 3 * 3600e3).toISOString() },
    weekly: { status: 'ok', percent: 56, resetsAt: new Date(Date.now() + 2 * 86400e3).toISOString() },
    monthly: { status: 'rate-limited', percent: 100, resetsAt: new Date(Date.now() + 9 * 3600e3).toISOString() }
  }
}

async function main() {
  const t = makeChecker()
  const requests = []
  let mode = 'ok'
  const server = http.createServer((req, res) => {
    const auth = String(req.headers.authorization || '')
    requests.push({ url: req.url, fake: auth === `Bearer ${FAKE_KEY}` })
    if (req.url !== '/zen/go/v1/usage' || auth !== `Bearer ${FAKE_KEY}`) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(js({ error: { type: 'AuthError' } }))
      return
    }
    if (mode === 'no-plan') {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(js({ error: { type: 'EntitlementError' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(js(USAGE))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  process.env.SESSIONDECK_E2E_PROVIDER_USAGE_ORIGIN = origin
  process.env.OPENCODE_API_KEY = FAKE_KEY

  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-go-poll-')))
  const userData = path.join(root, 'userdata')
  const proj = path.join(root, 'proj')
  fs.mkdirSync(userData)
  fs.mkdirSync(proj)
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (x) => app.evaluate(x)
    const goAccount = async () => ((await ev('window.api.getUsage()')).accounts ?? []).find((a) => a.provider === 'opencode-go') ?? null
    const goStatus = async () => ((await ev('window.api.getUsage()')).agentStatus ?? []).find((s) => s.provider === 'opencode-go') ?? null

    t.check('no Go request before any OpenCode session', requests.length === 0, js(requests))
    const session = await ev(`window.api.createSession({ cwd: ${js(proj)}, name: 'go poll', agent: 'opencode' })`)

    const go = await waitFor(goAccount, 30000, 500)
    t.check('1. the Go account arrived from the app poller', !!go, js(go))
    t.check('1. all three windows, monthly 100% although rate-limited',
      !!go && go.fiveHour?.usedPercentage === 12 && go.sevenDay?.usedPercentage === 56 && go.monthly?.usedPercentage === 100, js(go))
    t.check('2. the request carried the fake key', requests.some((r) => r.fake), js(requests))
    const status = await goStatus()
    t.check('2. status ok', status?.kind === 'ok', js(status))
    await sleep(600)
    const bar = await ev(`document.querySelector('[data-account="opencode-go"]')?.innerText ?? null`)
    t.check('2. the status bar shows the Go group', typeof bar === 'string' && bar.length > 0, js(bar))
    const html = await ev('document.documentElement.outerHTML')
    t.check('2. the key never reaches the page', !html.includes(FAKE_KEY))

    mode = 'no-plan'
    await ev('window.api.refreshUsage()').catch(() => null)
    const noPlan = await waitFor(async () => ((await goStatus())?.kind === 'no-plan' ? true : null), 15000, 400)
    t.check('3. EntitlementError -> status no-plan', !!noPlan, js(await goStatus()))
    t.check('3. the Go bar is gone', (await goAccount()) === null, js(await goAccount()))

    await ev(`window.api.closeSession(${js(session.id)})`)
    const cleared = await waitFor(async () => ((await goStatus()) === null ? true : null), 15000, 400)
    t.check('4. closing the OpenCode session clears the Go status', !!cleared, js(await goStatus()))
  } catch (error) {
    t.check('run completed without exception', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
    server.close()
    await sleep(800)
    try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* a shell may still hold the folder */ }
  }
  process.exit(t.summary() ? 1 : 0)
}

main()
