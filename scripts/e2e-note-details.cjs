// E2E (D148): the core structured session notes. The built app runs on a temp profile; a temp git repo is the
// session folder. An outside MCP agent writes the Next step, checklist and links (ticket, MR, file); the Notes panel
// opened over MCP shows them, clicking the Jira chip opens its URL (recorded by the e2e seam, no browser), the file
// link opens the Preview tab, the UI adds and removes a Doc link (freshness turns 'you'), the branch row shows the
// git branch, Copy handoff says Copied, the session card shows ticket / links / Next step chips, sidebar search finds
// the session by ticket key, and a restart keeps next step and links.
// Run: node scripts/e2e-note-details.cjs  (needs git on PATH)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, JARVIS_TOOL_COUNT } = require('./e2e-lib.cjs')

const PORT = 9531
const BRANCH = 'feat/notes-e2e'

const configPath = (userData) => path.join(userData, 'jarvis', 'mcp.json')
const tokenPath = (userData) => path.join(userData, 'jarvis', 'mcp-token')
const readConfig = (userData) => JSON.parse(fs.readFileSync(configPath(userData), 'utf8')).mcpServers.sessiondeck
const readToken = (userData) => fs.readFileSync(tokenPath(userData), 'utf8').trim()

async function main() {
  const t = makeChecker()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-notes-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-notes-profile-'))
  const openedUrls = path.join(os.tmpdir(), `sd-e2e-notes-opened-${process.pid}-${Date.now()}.txt`)
  fs.writeFileSync(path.join(folder, 'notes-sample.md'), '# Sample\n\nhello from notes\n')
  execFileSync('git', ['init', '-b', BRANCH], { cwd: folder, stdio: 'ignore' })
  execFileSync('git', ['add', '-A'], { cwd: folder, stdio: 'ignore' })
  execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init'], { cwd: folder, stdio: 'ignore' })
  const folderName = path.basename(folder)
  process.env.SESSIONDECK_E2E_OPENED_URLS_FILE = openedUrls
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    let ev = (expression) => app.evaluate(expression)
    const store = async () => ev('window.api.getStore()')
    await ev("(() => { window.__e2eErrors = []; window.addEventListener('error', (e) => window.__e2eErrors.push('uncaught: ' + String((e && (e.message || e.error)) || ''))); window.addEventListener('unhandledrejection', (e) => window.__e2eErrors.push('rejection: ' + String(e && e.reason))); if (!window.__e2eConsoleHooked) { window.__e2eConsoleHooked = true; const original = console.error; console.error = (...args) => { window.__e2eErrors.push('console.error: ' + args.map((a) => String(a)).join(' ')); original(...args) } } return true })()")
    const pick = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
    const textOf = (selector) => ev('(' + pick(selector) + ')?.innerText ?? ""')
    const valueOf = (selector) => ev('(' + pick(selector) + ')?.value ?? ""')
    const attrOf = (selector, name) => ev('(' + pick(selector) + ')?.getAttribute(' + JSON.stringify(name) + ') ?? ""')
    const centerOf = (pickExpr) => ev('(() => { const el = ' + pickExpr + '; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()')
    const press = async (point) => {
      if (!point) throw new Error('nothing to click')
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
    const keyDown = (key, code, vk, modifiers = 0) => app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
    const keyUp = (key, code, vk, modifiers = 0) => app.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers })
    const pressKey = async (key, code, vk, modifiers = 0) => { await keyDown(key, code, vk, modifiers); await keyUp(key, code, vk, modifiers); await sleep(150) }
    const typeText = async (text) => {
      for (const ch of text) {
        await app.send('Input.dispatchKeyEvent', { type: 'char', text: ch, unmodifiedText: ch, key: ch })
        await sleep(30)
      }
      await sleep(150)
    }
    const replaceField = async (selector, text) => {
      await click(pick(selector), selector)
      await keyDown('a', 'KeyA', 65, 2)
      await keyUp('a', 'KeyA', 65, 2)
      await pressKey('Backspace', 'Backspace', 8)
      await typeText(text)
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
    const toolNames = async (url, token) => {
      const answer = await rpc(url, token, 'tools/list', {})
      return answer.json.result.tools.map((tool) => tool.name)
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

    // ---- the agent's new tools are served
    const names = await toolNames(cfg.url, token)
    t.check(`the MCP tool list has ${JARVIS_TOOL_COUNT} tools including the three note tools`, names.length === JARVIS_TOOL_COUNT && ['set_next_step', 'set_note_links', 'get_session_notes'].every((n) => names.includes(n)), String(names.length))

    // ---- an agent creates the session in a git folder and opens the Notes panel
    const created = await toolCall(cfg.url, token, 'create_session', { folder, name: 'notes e2e', agent: 'shell' })
    t.check('create_session makes a shell session in the git folder', !created.error && /Created "notes e2e"/.test(created.text), created.text)
    const session = await waitFor(async () => { const found = (await store()).data.sessions.find((x) => x.name === 'notes e2e'); return found || null }, 6000, 200)
    if (!session) throw new Error('session was not stored')
    const sessionId = session.id
    const panel = await toolCall(cfg.url, token, 'side_panel', { open: true, tab: 'notes', session: 'notes e2e' })
    const panelShown = await waitFor(() => ev('!!document.querySelector("[data-note-details]") || null'), 8000, 200)
    t.check('side_panel opens the Notes panel with the structured note section', !panel.error && !!panelShown, panel.text)

    // ---- the agent writes the Next step, todos and links
    const next = await toolCall(cfg.url, token, 'set_next_step', { session: 'notes e2e', text: '  Rotate the\n token after restart  ' })
    t.check('set_next_step answers with the cleaned line', !next.error && /Next step of "notes e2e": Rotate the token after restart/.test(next.text), next.text)
    const nextShown = await waitFor(() => ev('document.querySelector("[data-note-next-step]")?.value === "Rotate the token after restart" ? true : null'), 6000, 200)
    t.check('the Notes panel shows the agent Next step line', !!nextShown)
    const freshAgent = await waitFor(async () => { const text = await textOf('[data-note-freshness]'); return /Updated by agent/.test(text) ? text : null }, 6000, 200)
    t.check('the freshness line says the agent updated the notes', !!freshAgent, String(freshAgent))

    await toolCall(cfg.url, token, 'checklist_change', { session: 'notes e2e', action: 'add', items: ['Write docs', 'Run tests'] })
    await toolCall(cfg.url, token, 'checklist_change', { session: 'notes e2e', action: 'check', item: 'Write docs' })
    const linkList = [
      { label: 'JIRA-142', url: 'https://acme.atlassian.net/browse/JIRA-142' },
      { label: 'MR !87', url: 'https://gitlab.com/g/p/-/merge_requests/87' },
      { label: 'notes-sample.md', url: 'notes-sample.md' }
    ]
    const setLinks = await toolCall(cfg.url, token, 'set_note_links', { session: 'notes e2e', links: linkList })
    t.check('set_note_links guesses ticket, MR and file kinds', !setLinks.error && /JIRA-142 \(ticket\)/.test(setLinks.text) && /MR !87 \(mr\)/.test(setLinks.text) && /notes-sample.md \(file\)/.test(setLinks.text), setLinks.text)
    const rowsShown = await waitFor(() => ev('document.querySelectorAll("[data-note-link]").length === 3 ? true : null'), 6000, 200)
    t.check('the Notes panel shows three link chips', !!rowsShown)
    const rows = await ev('[...document.querySelectorAll("[data-note-link]")].map((li) => ({ kind: li.getAttribute("data-note-link-kind"), label: li.querySelector("[data-note-link-open]")?.innerText.trim() ?? "" }))')
    t.check('the chips show their kind and label in order', JSON.stringify(rows) === JSON.stringify([{ kind: 'ticket', label: 'JIRA-142' }, { kind: 'mr', label: 'MR !87' }, { kind: 'file', label: 'notes-sample.md' }]), JSON.stringify(rows))
    const ticketBadge = await textOf('[data-note-ticket]')
    t.check('the ticket key JIRA-142 is shown next to Next step', ticketBadge === 'JIRA-142', ticketBadge)

    const noted = await toolCall(cfg.url, token, 'get_session_notes', { session: 'notes e2e' })
    t.check('get_session_notes returns next step, links, checklist and freshness', !noted.error && noted.text.includes('Next step: Rotate the token after restart') && noted.text.includes('- [ticket] JIRA-142: https://acme.atlassian.net/browse/JIRA-142') && noted.text.includes('- [file] notes-sample.md: notes-sample.md') && noted.text.includes('Checklist (1/2 done):') && noted.text.includes('1. [x] Write docs') && /Updated by agent .*\./.test(noted.text), noted.text.slice(0, 400))

    // ---- clicking the Jira chip opens its URL (recorded by the e2e seam)
    await click('document.querySelector("[data-note-link-kind=ticket] [data-note-link-open]")', 'Jira link')
    const opened = await waitFor(() => (fs.existsSync(openedUrls) && fs.readFileSync(openedUrls, 'utf8').includes('https://acme.atlassian.net/browse/JIRA-142') ? true : null), 6000, 150)
    t.check('clicking the Jira chip opens its URL in the default browser', !!opened)

    // ---- clicking the file chip opens the Preview tab with the file
    await click('document.querySelector("[data-note-link-kind=file] [data-note-link-open]")', 'file link')
    const previewShown = await waitFor(() => ev('document.body.innerText.includes("hello from notes") && document.querySelector("[data-side-tab=preview]")?.getAttribute("aria-selected") === "true" ? true : null'), 10000, 250)
    t.check('clicking a file link opens the Preview tab with the file content', !!previewShown)
    await click('document.querySelector("[data-side-tab=notes]")', 'Notes tab')
    await waitFor(() => ev('!!document.querySelector("[data-note-next-step]") || null'), 6000, 200)

    // ---- the branch row: the git branch and the folder name
    const branchShown = await waitFor(async () => { const text = await textOf('[data-note-branch]'); return text === BRANCH ? text : null }, 8000, 200)
    t.check('the Notes panel shows the checked-out git branch', branchShown === BRANCH, String(branchShown))
    const repoText = await textOf('[data-note-repo]')
    t.check('the Branch row names the session folder', repoText === folderName, repoText)
    await click('document.querySelector("[data-note-copy-branch]")', 'copy branch')
    const branchCopied = await waitFor(async () => ((await textOf('[data-note-branch-copied]')) === 'Copied' ? true : null), 4000, 150)
    t.check('Copy branch shows Copied', !!branchCopied)

    // ---- the user adds and removes a Doc link in the panel
    await click('document.querySelector("[data-note-add-link]")', 'Add link')
    await waitFor(() => ev('!!document.querySelector("[data-note-link-url]") || null'), 5000, 150)
    await replaceField('[data-note-link-url]', 'https://www.figma.com/file/abc123')
    const guessed = await waitFor(async () => ((await valueOf('[data-note-link-kind-select]')) === 'doc' ? true : null), 4000, 150)
    t.check('typing a Figma URL guesses the Doc kind', !!guessed, String(await valueOf('[data-note-link-kind-select]')))
    await replaceField('[data-note-link-label]', 'Design')
    const addEnabled = await waitFor(() => ev('document.querySelector("[data-note-link-submit]") && !document.querySelector("[data-note-link-submit]").disabled ? true : null'), 4000, 150)
    if (!addEnabled) throw new Error('Add button stayed disabled')
    await click('document.querySelector("[data-note-link-submit]")', 'Add link submit')
    const addedRow = await waitFor(() => ev('document.querySelectorAll("[data-note-link]").length === 4 && !!document.querySelector("[data-note-link-kind=doc]") ? true : null'), 6000, 200)
    t.check('Add link adds the Doc chip to the list', !!addedRow)
    const savedByUser = await waitFor(async () => { const s = (await store()).data.sessions.find((x) => x.id === sessionId); return s && s.noteLinks && s.noteLinks.length === 4 && s.noteLinks.some((l) => l.label === 'Design' && l.kind === 'doc') && s.notesUpdatedBy === 'user' ? true : null }, 6000, 200)
    t.check('the UI link is stored and the freshness becomes the user', !!savedByUser)
    const freshUser = await waitFor(async () => { const text = await textOf('[data-note-freshness]'); return /Updated by you/.test(text) ? text : null }, 4000, 150)
    t.check('the freshness line says you updated the notes', !!freshUser, String(freshUser))

    await click('document.querySelector("[data-note-link-kind=doc] [data-note-link-remove]")', 'remove Doc link')
    const removed = await waitFor(async () => { const s = (await store()).data.sessions.find((x) => x.id === sessionId); return s && s.noteLinks && s.noteLinks.length === 3 && !s.noteLinks.some((l) => l.label === 'Design') ? true : null }, 6000, 200)
    t.check('removing the chip deletes the link from the store', !!removed)

    // ---- Copy handoff gives feedback
    await click('document.querySelector("[data-note-copy-handoff]")', 'Copy handoff')
    const handoffCopied = await waitFor(async () => ((await textOf('[data-note-copy-handoff]')).includes('Copied') ? true : null), 4000, 150)
    t.check('Copy handoff shows Copied', !!handoffCopied)

    // ---- the session card carries the note chips
    const cardSel = JSON.stringify('[data-session-card="' + sessionId + '"]'); const cardChips = await ev('(() => { const card = document.querySelector(' + cardSel + '); if (!card) return null; return { ticket: card.querySelector("[data-note-ticket-chip]")?.getAttribute("data-note-ticket-chip") ?? "", links: card.querySelector("[data-note-links-chip]")?.getAttribute("data-note-links-chip") ?? "", next: card.querySelector("[data-note-next-chip]")?.getAttribute("aria-label") ?? "" } })()')
    t.check('the session card shows the ticket chip, the 3-link chip and the Next step tooltip label', !!cardChips && cardChips.ticket === 'JIRA-142' && cardChips.links === '3' && cardChips.next === 'Next step: Rotate the token after restart', JSON.stringify(cardChips))

    // ---- sidebar search finds the session by ticket key, next step and notes text
    await click('document.querySelector(\'button[aria-label="Search sessions"]\')', 'search button')
    await click('document.querySelector(\'input[aria-label="Search sessions"]\')', 'search input')
    await typeText('JIRA-142')
    const foundByTicket = await waitFor(() => ev('!!document.querySelector(' + cardSel + ') || null'), 4000, 150)
    t.check('sidebar search finds the session by its ticket key', !!foundByTicket)
    await replaceField('input[aria-label="Search sessions"]', 'zzz-no-match')
    const hidden = await waitFor(() => ev('!document.querySelector(' + cardSel + ') ? true : null'), 4000, 150)
    t.check('a query that matches nothing hides the session card', !!hidden)
    await replaceField('input[aria-label="Search sessions"]', '')
    await waitFor(() => ev('!!document.querySelector(' + cardSel + ') || null'), 4000, 150)

    const errors = await ev('window.__e2eErrors || []')
    t.check('no renderer errors were logged', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors).slice(0, 300))

    // ---- a restart keeps the next step, links and freshness
    await sleep(1200)
    app.kill()
    await sleep(1200)
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    ev = (expression) => app.evaluate(expression)
    const loaded = await waitFor(async () => {
      const data = await ev('window.api.getStore()')
      return data && data.data && data.data.sessions.some((x) => x.id === sessionId) ? data : null
    }, 10000, 250)
    const kept = loaded?.data?.sessions?.find((x) => x.id === sessionId)
    t.check('after a restart the next step and the 3 links are still stored', !!kept && kept.nextStep === 'Rotate the token after restart' && Array.isArray(kept.noteLinks) && kept.noteLinks.length === 3 && kept.notesUpdatedBy === 'user', JSON.stringify(kept && { nextStep: kept.nextStep, links: kept.noteLinks && kept.noteLinks.length, by: kept.notesUpdatedBy }))
  } catch (error) {
    t.check('run completed without exception', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
    await sleep(600)
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temp cleanup */ }
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temp cleanup */ }
    try { fs.rmSync(openedUrls, { force: true }) } catch { /* temp cleanup */ }
  }
  process.exit(t.summary() ? 1 : 0)
}

main()
