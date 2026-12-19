// E2E (D149): live GitHub / GitLab PR/MR status on the notes link chips (item 5 of the D148 list). The built app runs
// on a temp profile; SESSIONDECK_E2E_LINK_STATUS_FILE answers gh / glab calls from a JSON map (no network, no CLI).
// The Notes panel shows an Open + checks passing GitHub PR badge and an Open + checks failing GitLab MR badge, a doc
// link gets no badge, clicking a badge refreshes (merged / closed), a PR whose CLI call fails shows one muted note,
// and a later successful read turns it into a pending-checks badge. An outside MCP agent writes the links.
// Run: node scripts/e2e-pr-status.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9532
const GH1 = 'https://github.com/acme/app/pull/12'
const GH2 = 'https://github.com/acme/app/pull/99'
const GL1 = 'https://gitlab.com/acme/app/-/merge_requests/7'
const DOC = 'https://acme.atlassian.net/wiki/spaces/ENG/pages/1/Design'

const configPath = (userData) => path.join(userData, 'jarvis', 'mcp.json')
const tokenPath = (userData) => path.join(userData, 'jarvis', 'mcp-token')
const readConfig = (userData) => JSON.parse(fs.readFileSync(configPath(userData), 'utf8')).mcpServers.sessiondeck
const readToken = (userData) => fs.readFileSync(tokenPath(userData), 'utf8').trim()

async function main() {
  const t = makeChecker()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-prstatus-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-prstatus-profile-'))
  const statusFile = path.join(os.tmpdir(), `sd-e2e-prstatus-map-${process.pid}-${Date.now()}.json`)
  let statusMap = {
    ['gh|' + GH1]: {
      code: 0,
      stdout: JSON.stringify({ url: GH1, number: 12, state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] }),
      stderr: ''
    },
    ['glab|' + GL1]: { code: 0, stdout: JSON.stringify({ state: 'opened', draft: false, pipeline: { status: 'failed' } }), stderr: '' }
  }
  const writeStatus = () => fs.writeFileSync(statusFile, JSON.stringify(statusMap))
  writeStatus()
  process.env.SESSIONDECK_E2E_LINK_STATUS_FILE = statusFile
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (expression) => app.evaluate(expression)
    const store = async () => ev('window.api.getStore()')
    await ev("(() => { window.__e2eErrors = []; window.addEventListener('error', (e) => window.__e2eErrors.push('uncaught: ' + String((e && (e.message || e.error)) || ''))); window.addEventListener('unhandledrejection', (e) => window.__e2eErrors.push('rejection: ' + String(e && e.reason))); if (!window.__e2eConsoleHooked) { window.__e2eConsoleHooked = true; const original = console.error; console.error = (...args) => { window.__e2eErrors.push('console.error: ' + args.map((a) => String(a)).join(' ')); original(...args) } } return true })()")
    const pick = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
    const textOf = (selector) => ev('(' + pick(selector) + ')?.innerText ?? ""')
    const centerOf = (pickExpr) => ev('(() => { const el = ' + pickExpr + '; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()')
    const press = async (point) => {
      await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 })
      await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 })
      await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 })
      await sleep(250)
    }
    const click = async (pickExpr, label) => {
      const point = await waitFor(() => centerOf(pickExpr), 8000, 200)
      if (!point) throw new Error('target not found: ' + label)
      await press(point)
    }

    const rpcId = { value: 0 }
    const postJson = async (url, token, body) => {
      const headers = { 'content-type': 'application/json' }
      if (token) headers.authorization = 'Bearer ' + token
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
      const text = await response.text()
      let json = null
      try { json = text ? JSON.parse(text) : null } catch { /* non-JSON */ }
      return { status: response.status, json, text }
    }
    const rpc = (url, token, method, params) => postJson(url, token, { jsonrpc: '2.0', id: ++rpcId.value, method, params })
    const toolCall = async (url, token, name, args = {}) => {
      const answer = await rpc(url, token, 'tools/call', { name, arguments: args })
      if (answer.json && answer.json.error) return { text: answer.json.error.message, error: true }
      return { text: answer.json.result.content[0].text, error: answer.json.result.isError === true }
    }

    const filesReady = await waitFor(() => (fs.existsSync(configPath(userData)) && fs.existsSync(tokenPath(userData)) ? true : null), 15000, 200)
    if (!filesReady) throw new Error('MCP files were not written')
    const cfg = readConfig(userData)
    const token = readToken(userData)
    const ready = await waitFor(async () => {
      try {
        const answer = await rpc(cfg.url, token, 'tools/list', {})
        return answer.status === 200 ? true : null
      } catch { return null }
    }, 15000, 250)
    if (!ready) throw new Error('MCP endpoint did not answer')

    const created = await toolCall(cfg.url, token, 'create_session', { folder, name: 'pr e2e', agent: 'shell' })
    if (created.error) throw new Error('create_session failed: ' + created.text)
    const session = await waitFor(async () => (await store()).data.sessions.find((x) => x.name === 'pr e2e') || null, 6000, 200)
    if (!session) throw new Error('session was not stored')
    await toolCall(cfg.url, token, 'side_panel', { open: true, tab: 'notes', session: 'pr e2e' })
    const panelShown = await waitFor(() => ev('!!document.querySelector("[data-note-details]") || null'), 8000, 200)
    t.check('side_panel opens the Notes panel', !!panelShown)

    const links = [
      { label: 'app PR', url: GH1 },
      { label: 'MR 7', url: GL1 },
      { label: 'Design doc', url: DOC }
    ]
    const setLinks = await toolCall(cfg.url, token, 'set_note_links', { session: 'pr e2e', links })
    t.check('set_note_links stores the PR, MR and doc links', !setLinks.error && /Set 3 link\(s\)/.test(setLinks.text), setLinks.text)
    const rowsShown = await waitFor(() => ev('document.querySelectorAll("[data-note-link]").length === 3 ? true : null'), 6000, 200)
    t.check('the Notes panel shows three link chips', !!rowsShown)

    const badgeInfo = () => ev('[...document.querySelectorAll("[data-note-link]")].map((li) => { const b = li.querySelector("[data-note-link-status]"); return { label: li.querySelector("[data-note-link-open]")?.innerText.trim() ?? "", state: b?.getAttribute("data-pr-state") ?? "", checks: b?.getAttribute("data-pr-checks") ?? "", text: b?.innerText.trim() ?? "", title: b?.getAttribute("title") ?? "" } })')
    const chips = await waitFor(async () => { const list = await badgeInfo(); return list.filter((c) => c.state !== '').length === 2 ? list : null }, 10000, 250) ?? await badgeInfo()
    const ghChip = chips.find((c) => c.label === 'app PR')
    const glChip = chips.find((c) => c.label === 'MR 7')
    const docChip = chips.find((c) => c.label === 'Design doc')
    t.check('the GitHub PR chip shows Open with a passing-checks mark', !!ghChip && ghChip.state === 'open' && ghChip.checks === 'passing' && ghChip.text.includes('Open') && ghChip.text.includes('✓'), JSON.stringify(ghChip))
    t.check('the GitHub PR tooltip names the PR, its checks and the approval', !!ghChip && ghChip.title === 'PR #12: Open · checks passing · approved', ghChip && ghChip.title)
    t.check('the GitLab MR chip shows Open with a failing-checks mark', !!glChip && glChip.state === 'open' && glChip.checks === 'failing' && glChip.text.includes('✗'), JSON.stringify(glChip))
    t.check('the doc link gets no status badge', !!docChip && docChip.state === '' && docChip.text === '', JSON.stringify(docChip))
    const noNote = await ev('document.querySelector("[data-note-link-status-note]") ? true : false')
    t.check('no status note is shown while every PR read works', noNote === false)

    // ---- rewrite the answer file and click a badge: every badge refreshes
    statusMap = {
      ['gh|' + GH1]: {
        code: 0,
        stdout: JSON.stringify({ url: GH1, number: 12, state: 'MERGED', isDraft: false, statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] }),
        stderr: ''
      },
      ['glab|' + GL1]: { code: 0, stdout: JSON.stringify({ state: 'closed', pipeline: { status: 'skipped' } }), stderr: '' }
    }
    writeStatus()
    await click('document.querySelector("[data-note-link-status]")', 'PR status badge')
    const refreshed = await waitFor(async () => { const list = await badgeInfo(); const g = list.find((c) => c.label === 'app PR'); const l = list.find((c) => c.label === 'MR 7'); return g && l && g.state === 'merged' && l.state === 'closed' ? list : null }, 8000, 250) ?? await badgeInfo()
    const mergedChip = refreshed.find((c) => c.label === 'app PR')
    const closedChip = refreshed.find((c) => c.label === 'MR 7')
    t.check('clicking a badge refreshes it to Merged', !!mergedChip && mergedChip.state === 'merged' && mergedChip.text.startsWith('Merged') && mergedChip.text.includes('✓') && mergedChip.checks === 'passing', JSON.stringify(mergedChip))
    t.check('the GitLab MR refreshes to Closed with no checks mark', !!closedChip && closedChip.state === 'closed' && closedChip.checks === 'none' && closedChip.text === 'Closed', JSON.stringify(closedChip))

    // ---- a PR whose CLI call fails: no badge, one muted note; a later good read turns it into a pending badge
    statusMap['gh|' + GH2] = { code: 1, stdout: '', stderr: 'not logged in to github.com' }
    writeStatus()
    const fourLinks = [...links, { label: 'broken PR', url: GH2 }]
    await toolCall(cfg.url, token, 'set_note_links', { session: 'pr e2e', links: fourLinks })
    const noteShown = await waitFor(async () => { const text = await textOf('[data-note-link-status-note]'); return text === 'Live PR/MR status unavailable: not logged in to github.com' ? text : null }, 8000, 250)
    t.check('a failed PR read shows one muted unavailable note', !!noteShown, String(noteShown))
    const brokenChip = (await badgeInfo()).find((c) => c.label === 'broken PR')
    t.check('the failing PR link has no badge while its status is unknown', !!brokenChip && brokenChip.state === '', JSON.stringify(brokenChip))

    statusMap['gh|' + GH2] = {
      code: 0,
      stdout: JSON.stringify({ url: GH2, number: 99, state: 'OPEN', isDraft: false, statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: null }] }),
      stderr: ''
    }
    writeStatus()
    await click('document.querySelector("[data-note-link-status]")', 'PR status badge')
    const pendingChip = await waitFor(async () => { const found = (await badgeInfo()).find((c) => c.label === 'broken PR'); return found && found.state === 'open' && found.checks === 'pending' ? found : null }, 8000, 250)
    t.check('a later successful read shows the PR as Open with pending checks', !!pendingChip && pendingChip.text.includes('Open') && pendingChip.text.includes('…'), JSON.stringify(pendingChip))
    const noteGone = await waitFor(() => ev('!document.querySelector("[data-note-link-status-note]") ? true : null'), 6000, 200)
    t.check('the unavailable note disappears once every PR reads', noteGone === true)

    const errors = await ev('window.__e2eErrors || []')
    t.check('no renderer errors were logged', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors).slice(0, 300))
  } catch (error) {
    t.check('run completed without exception', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
    await sleep(600)
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temp cleanup */ }
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temp cleanup */ }
    try { fs.rmSync(statusFile, { force: true }) } catch { /* temp cleanup */ }
  }
  process.exit(t.summary() ? 1 : 0)
}

main()
