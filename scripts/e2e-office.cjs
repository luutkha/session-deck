// E2E: Office mode (D101) against the built app, with a FAKE claude (no plan cost).
// Proves: the Office mode button and screen, "Start team" creates exactly ONE session per adviser role (a second start
// reuses them), each Office session is launched with its own MCP config + role prompt file, the shared Office MCP server
// gives each role its own tool list (decided by the headers in that session's config), a Tech Lead tool call reaches the
// task store and the Question hub, and the real person's answer is stored.
// Run: npx electron-vite build && node scripts/e2e-office.cjs   (screenshot: E2E_SHOT_DIR=<dir>)
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9471
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

/** A small git repo with one commit on main (D102: the office repo a developer gets a worktree of). */
function makeRepo(root) {
  const repo = path.join(root, 'my-app')
  fs.mkdirSync(repo, { recursive: true })
  git(root, 'init', '-q', '-b', 'main', repo)
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  return repo
}

function writeFakeClaude(binDir, argsDir) {
  fs.writeFileSync(path.join(binDir, 'claude.cmd'), '@echo off\r\nnode "%~dp0fake-claude.js" %*\r\n')
  // Behaves like the real TUI at start: it shows the folder-trust menu ("No, exit" preselected) and only continues after
  // Down and Enter arrive as SEPARATE writes (LESSONS: an Enter glued to the arrow is dropped). Raw mode like the real one.
  // After that it echoes what is typed, so the e2e can read the typed prompt from the terminal replay.
  fs.writeFileSync(
    path.join(binDir, 'fake-claude.js'),
    String.raw`const fs = require('node:fs'), path = require('node:path')
const dir = ${JSON.stringify(argsDir)}
fs.writeFileSync(path.join(dir, 'args-' + process.pid + '.json'), JSON.stringify(process.argv.slice(2)))
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.resume()
let state = 'trust'
process.stdout.write('Do you trust the files in this folder?\r\n Claude Code may read, edit and execute files here.\r\n > 1. No, exit\r\n   2. Yes, I trust this folder\r\n')
process.stdin.on('data', (chunk) => {
  const text = chunk.toString()
  if (state === 'trust') {
    if (text === '\x1b[B') state = 'down'
    return
  }
  if (state === 'down') {
    if (text === '\r') {
      state = 'ready'
      fs.writeFileSync(path.join(dir, 'trusted-' + process.pid), '1')
      // Like the real TUI: the screen is cleared and redrawn after the menu (Jarvis's trust check reads the screen tail).
      process.stdout.write('\x1b[2J\x1b[H' + 'welcome to the fake claude\r\n'.repeat(200) + 'fake claude ready\r\n> ')
    }
    return
  }
  process.stdout.write(text)
})
setInterval(() => {}, 1 << 30)
`
  )
}

async function rpc(config, method, params) {
  const server = config.mcpServers.office
  const response = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...server.headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  const text = await response.text()
  return text.length > 0 ? JSON.parse(text) : null
}

async function main() {
  const t = makeChecker()
  let app
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-office-'))
  const binDir = path.join(root, 'bin')
  const argsDir = path.join(root, 'args')
  const worktreesRoot = path.join(root, 'wt')
  for (const dir of [binDir, argsDir]) fs.mkdirSync(dir)
  writeFakeClaude(binDir, argsDir)
  process.env.PATH = binDir + path.delimiter + process.env.PATH
  const js = (value) => JSON.stringify(value)

  try {
    app = await launchApp({ port: PORT })
    await sleep(1500)
    const ev = (expression) => app.evaluate(expression)
    const click = async (expr, label) => {
      const point = await waitFor(
        () => ev(`(() => { const n = ${expr}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`),
        8000, 200
      )
      if (!point) throw new Error('not found: ' + label)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await app.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 })
      }
      await sleep(400)
    }

    // ---------- the mode and its screen
    await click(`document.querySelector('[data-mode="office"]')`, 'Office mode button')
    const screen = await waitFor(() => ev(`!!document.querySelector('[data-office-view]')`), 8000, 200)
    t.check('Office mode shows the Office screen', !!screen)
    // Failure diagnostics: focus requests, clicks and view changes. The test window opens on the real desktop, so a click
    // the person makes on their OWN app can land here (seen 2026-11-29: a click on the sidebar's Tech Lead card left the
    // Office screen mid-run). Run this suite while not using the mouse; a failure prints this trace.
    await ev(`(() => {
      window.__trace = []
      const mark = (what) => window.__trace.push(Math.round(performance.now()) + ' ' + what)
      window.api.onFocusSession((id) => mark('focusSession ' + id))
      document.addEventListener('click', (e) => mark('click on ' + (e.target.closest('button')?.innerText || e.target.tagName) + ' at ' + e.clientX + ',' + e.clientY), true)
      let last = null
      setInterval(() => {
        const now = document.querySelector('[data-office-view]') ? 'office-view' : 'other-view:' + (document.querySelector('[role=tab][aria-selected=true]')?.innerText || '?')
        if (now !== last) { mark(now); last = now }
      }, 50)
      return true
    })()`)

    // D102: every sound event the window receives (session id + event), and worktrees under this run's temp folder.
    await ev(`(() => { window.__sounds = []; window.api.onAttentionSound((sessionId, event) => window.__sounds.push({ sessionId, event })); return true })()`)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(worktreesRoot)} } })`)

    // ---------- start the team (through the button, like the user)
    await click(`[...document.querySelectorAll('[data-office-view] button')].find((b) => b.innerText.trim() === 'Start team')`, 'Start team')
    const four = await waitFor(async () => {
      const snap = await ev('window.api.officeState()')
      return snap.advisors.every((a) => a.session !== undefined) ? snap : null
    }, 30000, 500)
    t.check('Start team gives each of the 4 advisers a session', !!four && four.advisors.length === 4)

    // ---------- one main session per role: starting again reuses them
    const before = (await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole !== undefined).length
    await ev('window.api.officeStartAdvisors()')
    const after = (await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole !== undefined).length
    t.check('a second start does not create more sessions (one per role)', before === 4 && after === 4)
    const roles = (await ev('window.api.getStore()')).data.sessions.map((s) => s.officeRole).filter(Boolean).sort().join(',')
    t.check('the sessions are ba, dba, sa and techlead', roles === 'ba,dba,sa,techlead')

    // ---------- launch files: each fake claude got --mcp-config and --append-system-prompt-file
    const launched = await waitFor(() => {
      const files = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))
      return files.length >= 4 ? files.map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8'))) : null
    }, 30000, 500)
    t.check('4 Claude processes were launched', !!launched && launched.length >= 4)
    const withMcp = (launched || []).filter((a) => a.includes('--mcp-config') && a.includes('--append-system-prompt-file'))
    t.check('every Office session got an MCP config and a role prompt file', withMcp.length === (launched || []).length && withMcp.length >= 4)

    // ---------- the folder-trust question is answered for every Office session (otherwise they all sit on it)
    const trusted = await waitFor(() => (fs.readdirSync(argsDir).filter((f) => f.startsWith('trusted-')).length >= 4 ? true : null), 30000, 500)
    t.check('every Office session got its folder-trust question answered', !!trusted)

    // ---------- the shared MCP server tells roles apart by their config headers
    const configs = withMcp.map((a) => JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8')))
    const byRole = Object.fromEntries(configs.map((c) => [c.mcpServers.office.headers['x-office-role'], c]))
    const names = async (role) => (await rpc(byRole[role], 'tools/list', {})).result.tools.map((x) => x.name)
    const lead = await names('techlead')
    const analyst = await names('ba')
    t.check('the Tech Lead has the control tools', ['office_assign', 'office_create_developer', 'office_raise_question'].every((n) => lead.includes(n)))
    t.check('the BA can only ask and list', analyst.includes('office_ask') && !analyst.includes('office_assign') && !analyst.includes('office_raise_question'))
    const noAuth = await fetch(byRole.techlead.mcpServers.office.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    t.check('the MCP server refuses a call without the token', noAuth.status === 401)

    // ---------- a Tech Lead tool call reaches the task store and the Question hub
    const call = (config, name, args) => rpc(config, 'tools/call', { name, arguments: args })
    const made = await call(byRole.techlead, 'office_create_task', { title: 'Build login page', description: 'Email + password login' })
    const taskText = JSON.stringify(made)
    t.check('office_create_task answers with a task id', /Build login page|task/i.test(taskText) && !made.result?.isError)
    let snap = await ev('window.api.officeState()')
    const task = snap.tasks.find((x) => x.title === 'Build login page')
    t.check('the task is in the Office snapshot (planning)', !!task && task.status === 'planning')
    await call(byRole.techlead, 'office_raise_question', { task_id: task.id, question: 'Which payment provider do we use?', context: 'Asked the SA and BA: neither knows.' })
    snap = await ev('window.api.officeState()')
    const question = snap.questions.find((q) => q.text.includes('payment provider'))
    t.check('the question reached the Question hub (open)', !!question && question.status === 'open')
    t.check('the task is now pending the question', snap.tasks.find((x) => x.id === task.id)?.status === 'pending-question')
    const shownQuestion = await waitFor(() => ev(`!!document.querySelector('[data-office-question=${js(question.id)}]')`), 8000, 200)
    t.check('the Office screen shows the question for the real person', !!shownQuestion)

    // ---------- the real person answers
    await ev(`window.__trace.push(Math.round(performance.now()) + ' e2e: answer question')`)
    snap = await ev(`window.api.officeAnswerQuestion(${js(question.id)}, 'Use Stripe.')`)
    await ev(`window.__trace.push(Math.round(performance.now()) + ' e2e: answer returned')`)
    const answered = snap.questions.find((q) => q.id === question.id)
    t.check('the answer is stored on the question', answered?.status === 'answered' && answered.answer === 'Use Stripe.')

    // ---------- the real person sends a task through the form
    const typeInto = async (selector, text) => {
      await click(`document.querySelector(${js(selector)})`, selector)
      await app.send('Input.insertText', { text })
      await sleep(250)
    }
    await typeInto('[data-office-task-title]', 'Add dark mode')
    await typeInto('[data-office-task-description]', 'A toggle in settings, remembered between runs.')
    await click(`document.querySelector('[data-office-task-send]')`, 'Send to team')
    const sent = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.tasks.find((x) => x.title === 'Add dark mode') || null
    }, 20000, 400)
    t.check('the form stores the task (planning)', !!sent && sent.status === 'planning')
    t.check('the task log says it went to the Tech Lead', !!sent && sent.notes.some((n) => /Tech Lead/.test(n)))
    const leadSession = (await ev('window.api.getStore()')).data.sessions.find((x) => x.officeRole === 'techlead')
    const typed = await waitFor(async () => {
      const replay = await ev(`window.api.ptyReplay(${js(leadSession.id)})`)
      return /New task from the user/.test(typeof replay === 'string' ? replay : replay.data || '') ? true : null
    }, 70000, 500)
    t.check('the Tech Lead session received the task prompt', !!typed)
    if (!typed) {
      const replay = await ev(`window.api.ptyReplay(${js(leadSession.id)})`)
      const state = await ev('window.api.officeState()')
      console.log('DEBUG notes:', JSON.stringify(state.tasks.find((x) => x.title === 'Add dark mode')?.notes))
      console.log('DEBUG replay tail:', JSON.stringify(String(replay.data || replay).slice(-500)))
    }
    const cleared = await waitFor(() => ev(`document.querySelector('[data-office-task-title]').value === ''`), 120000, 500)
    t.check('the form clears after sending', cleared === true)

    // ======================================================================== D102 (Office v2)
    const replayOf = async (sessionId) => {
      const replay = await ev(`window.api.ptyReplay(${js(sessionId)})`)
      return typeof replay === 'string' ? replay : String(replay.data || '')
    }
    const isError = (response) => response?.result?.isError === true || response?.error !== undefined

    // ---------- structured questions raised as one batch; the task waits for ALL of them
    const batch = await call(byRole.techlead, 'office_raise_question', {
      task_id: task.id,
      context: 'Asked the SA and the DBA: it is the customer\'s call.',
      questions: [
        { text: 'Which database?', kind: 'single', options: [{ id: 'pg', label: 'PostgreSQL' }, { id: 'my', label: 'MySQL' }], recommended: 'pg' },
        { text: 'Which platforms?', kind: 'multi', options: [{ id: 'web', label: 'Web' }, { id: 'ios', label: 'iOS' }, { id: 'and', label: 'Android' }] },
        { text: 'Ship behind a feature flag?', kind: 'confirm', recommended: 'yes' }
      ]
    })
    t.check('D102: a batch of structured questions is accepted', !isError(batch), JSON.stringify(batch).slice(0, 300))
    snap = await ev('window.api.officeState()')
    const batchQs = snap.questions.filter((q) => q.task === task.id && q.status === 'open')
    t.check('D102: the three questions share one batch and keep their kinds',
      batchQs.length === 3 && new Set(batchQs.map((q) => q.batchId)).size === 1 && batchQs.map((q) => q.kind).sort().join(',') === 'confirm,multi,single')
    t.check('D102: the task is on hold', snap.tasks.find((x) => x.id === task.id)?.status === 'pending-question')
    const card = await waitFor(() => ev(`(() => { const g = document.querySelector('[data-office-question-group=${js(task.id)}]'); if (!g) return null; const pg = g.querySelector('[data-office-option="pg"]'); return { radios: g.querySelectorAll('input[type=radio]').length, boxes: g.querySelectorAll('input[type=checkbox]').length, pgChecked: !!pg && pg.checked, confirm: g.querySelectorAll('[data-office-confirm]').length } })()`), 8000, 200)
    t.check('D102: the hub shows one card with radios, checkboxes and Yes/No, the recommendation preselected',
      !!card && card.radios >= 2 && card.boxes >= 3 && card.confirm === 2 && card.pgChecked, JSON.stringify(card))
    const sounds = await waitFor(() => ev(`window.__sounds.some((s) => s.event === 'office-question') ? window.__sounds : null`), 8000, 200)
    t.check('D102: new questions play the Office question sound', !!sounds)

    const held = await call(byRole.techlead, 'office_set_task_status', { task_id: task.id, status: 'in-progress' })
    t.check('D102: the Tech Lead cannot move a task on hold', isError(held) || /on hold|waiting|pending/i.test(JSON.stringify(held)))

    // one answer through the API: the task stays on hold and the Tech Lead hears nothing yet. The earlier "Use Stripe"
    // answer already released this task once, so count the "all answered" messages instead of looking for one.
    const allAnswered = `All questions for task ${task.id}`
    const countAll = async () => (await replayOf(leadSession.id)).split(allAnswered).length - 1
    const toldBefore = await countAll()
    const single = batchQs.find((q) => q.kind === 'single')
    snap = await ev(`window.api.officeAnswerQuestions([{ questionId: ${js(single.id)}, selected: ['pg'], text: '' }])`)
    t.check('D102: a partial answer keeps the task on hold', snap.tasks.find((x) => x.id === task.id)?.status === 'pending-question')
    await sleep(1500)
    t.check('D102: the Tech Lead is not told after a partial answer', (await countAll()) === toldBefore, `${toldBefore} -> ${await countAll()}`)

    // the rest through the screen, like the person: tick Web, keep the recommended Yes, submit
    await click(`document.querySelector('[data-office-question-group=${js(task.id)}] [data-office-option="web"]')`, 'Web option')
    await click(`document.querySelector('[data-office-question-group=${js(task.id)}] [data-office-submit-answers]')`, 'Submit answers')
    const released = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      const now = state.tasks.find((x) => x.id === task.id)
      return now && now.status !== 'pending-question' ? now : null
    }, 15000, 300)
    t.check('D102: the last answer releases the task to its status before the hold', released?.status === 'planning', released?.status)
    const told = await waitFor(async () => ((await countAll()) === toldBefore + 1 ? true : null), 30000, 500)
    t.check('D102: the Tech Lead gets all the answers in one message', !!told)
    snap = await ev('window.api.officeState()')
    const multi = snap.questions.find((q) => q.text === 'Which platforms?')
    t.check('D102: structured answers are stored readably', multi?.status === 'answered' && multi.answerData?.selected.includes('web') && /Web/.test(multi.answer || ''))

    // ---------- Retry the current step from the task card's right-click menu
    const cardPoint = await waitFor(() => ev(`(() => { const n = document.querySelector('[data-office-task=${js(sent.id)}]'); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 8000, 200)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await app.send('Input.dispatchMouseEvent', { type, x: cardPoint.x, y: cardPoint.y, button: type === 'mouseMoved' ? 'none' : 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 })
    }
    await sleep(400)
    await click(`document.querySelector('[data-office-task-menu="retry"]')`, 'Retry menu item')
    const retried = await waitFor(async () => ((await replayOf(leadSession.id)).includes('Retry of the last step') ? true : null), 30000, 500)
    t.check('D102: right-click > Retry sends the last step to the Tech Lead again', !!retried)

    // ---------- a finished user task needs a report; the person is notified and can read it later
    const noReport = await call(byRole.techlead, 'office_set_task_status', { task_id: sent.id, status: 'done' })
    t.check('D102: closing a user task without a report is refused', isError(noReport) || /report/i.test(JSON.stringify(noReport)))
    const withReport = await call(byRole.techlead, 'office_set_task_status', { task_id: sent.id, status: 'done', report: '# Dark mode\n\nAdded a toggle in settings; it is remembered.\n\n## Tests\n- unit tests pass' })
    t.check('D102: closing it with a report works', !isError(withReport), JSON.stringify(withReport).slice(0, 300))
    snap = await ev('window.api.officeState()')
    const doneTask = snap.tasks.find((x) => x.id === sent.id)
    t.check('D102: the task is done with an unread report', doneTask?.status === 'done' && doneTask.report?.read === false)
    const reportSound = await waitFor(() => ev(`window.__sounds.some((s) => s.event === 'office-report') ? true : null`), 8000, 200)
    t.check('D102: the report plays the report sound', !!reportSound)
    await click(`document.querySelector('[data-office-report=${js(sent.id)}]')`, 'report row')
    const shown = await waitFor(() => ev(`(() => { const d = document.querySelector('[data-office-report-dialog]'); return d && /Added a toggle/.test(d.innerText) ? true : null })()`), 10000, 300)
    t.check('D102: the report opens in the viewer', !!shown)
    await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    const read = await waitFor(async () => ((await ev('window.api.officeState()')).tasks.find((x) => x.id === sent.id)?.report?.read === true ? true : null), 8000, 300)
    t.check('D102: opening the report marks it read', !!read)

    // ---------- a repo for the office; a developer gets its own new worktree of it
    const repo = makeRepo(root)
    snap = await ev(`window.api.officeAddRepo(${js(repo)})`)
    const officeRepo = snap.repos.find((r) => r.name === 'my-app')
    t.check('D102: a repository can be added to the office', !!officeRepo)
    const listed = await call(byRole.techlead, 'office_list_repos', {})
    t.check('D102: the Tech Lead can list the office repos', JSON.stringify(listed).includes('my-app'))
    const argsBefore = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-')).length
    const createdDev = await call(byRole.techlead, 'office_create_developer', { name: 'Ada', repo_id: officeRepo.id })
    t.check('D102: office_create_developer with a repo works', !isError(createdDev), JSON.stringify(createdDev).slice(0, 300))
    const store = (await ev('window.api.getStore()')).data
    const ada = store.sessions.find((s) => s.officeRole === 'developer' && s.name === 'Ada')
    const adaTree = ada && (store.worktrees || []).find((w) => w.id === ada.worktreeId)
    t.check('D102: the developer runs in its own new worktree (Code mode) under the worktrees root',
      !!adaTree && adaTree.path.toLowerCase().startsWith(worktreesRoot.toLowerCase()) && fs.existsSync(path.join(adaTree.path, 'README.md')) && adaTree.branch !== 'main', adaTree?.path)

    // ---------- per-developer settings: the session restarts with its own model and instructions
    await waitFor(() => (fs.readdirSync(argsDir).filter((f) => f.startsWith('args-')).length > argsBefore ? true : null), 30000, 500)
    const argsBeforeConfig = new Set(fs.readdirSync(argsDir).filter((f) => f.startsWith('args-')))
    await ev(`window.api.officeSetDeveloperConfig(${js(ada.id)}, { model: 'claude-e2e-model', extraInstructions: 'Always write a test first.' })`)
    const restartedArgs = await waitFor(() => {
      const fresh = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-') && !argsBeforeConfig.has(f))
      const parsed = fresh.map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8')))
      return parsed.find((a) => a.includes('claude-e2e-model')) || null
    }, 30000, 500)
    t.check('D102: a developer restarts with its own model', !!restartedArgs)
    const promptFile = restartedArgs && restartedArgs[restartedArgs.indexOf('--append-system-prompt-file') + 1]
    t.check('D102: ...and its extra instructions in its prompt', !!promptFile && fs.readFileSync(promptFile, 'utf8').includes('Always write a test first.'))

    // ---------- custom adviser role and a re-designed workflow (DBA off)
    snap = await ev('window.api.officeState()')
    const nextSettings = {
      ...snap.settings,
      customRoles: [{ id: 'custom-qa', title: 'QA Engineer', summary: 'Owns the test plan.', systemPrompt: 'You are the QA Engineer.', hubFolder: 'qa', mayAsk: ['techlead'] }],
      workflow: { ...snap.settings.workflow, disabledRoles: ['dba'], intake: ['ba', 'custom-qa'] }
    }
    snap = await ev(`window.api.officeSetSettings(${js(nextSettings)})`)
    const adviserRoles = snap.advisors.map((a) => a.role)
    t.check('D102: a custom role joins the advisers and a switched-off one leaves', adviserRoles.includes('custom-qa') && !adviserRoles.includes('dba'), adviserRoles.join(','))
    await ev('window.api.officeStartAdvisors()')
    const qaSession = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'custom-qa') || null, 15000, 300)
    t.check('D102: Start team gives the custom role its one session', !!qaSession)
    const askTool = (await rpc(byRole.techlead, 'tools/list', {})).result.tools.find((x) => x.name === 'office_ask')
    const askEnum = askTool?.inputSchema?.properties?.role?.enum || []
    t.check('D102: the Tech Lead can ask the custom role, not the switched-off one', askEnum.includes('custom-qa') && !askEnum.includes('dba'), askEnum.join(','))
    await click(`document.querySelector('[data-office-settings-toggle]')`, 'Settings toggle')
    await click(`document.querySelector('[data-office-settings-tab="roles"]')`, 'Roles tab')
    const roleItem = await waitFor(() => ev(`!!document.querySelector('[data-office-role-item="custom-qa"]') || null`), 8000, 200)
    t.check('D102: the template editor lists the custom role', !!roleItem)

    // ---------- Office sessions never play attention sounds
    const officeIds = new Set((await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole !== undefined).map((s) => s.id))
    const officeSessionSounds = (await ev('window.__sounds')).filter((s) => officeIds.has(s.sessionId))
    t.check('D102: no attention sound came from an Office session', officeSessionSounds.length === 0, JSON.stringify(officeSessionSounds))

    // ---------- screenshot
    if (process.env.E2E_SHOT_DIR) {
      fs.mkdirSync(process.env.E2E_SHOT_DIR, { recursive: true })
      const shot = await app.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, 'office.png'), Buffer.from(shot.result.data, 'base64'))
    }

    // ---------- cleanup: the sessions this run made
    for (const s of (await ev('window.api.getStore()')).data.sessions) {
      if (s.officeRole !== undefined) await ev(`window.api.removeSession(${js(s.id)})`).catch(() => undefined)
    }
  } catch (error) {
    console.error('FAILED:', error)
    t.check('suite ran to the end', false)
    if (app && process.env.E2E_SHOT_DIR) {
      try {
        fs.mkdirSync(process.env.E2E_SHOT_DIR, { recursive: true })
        const shot = await app.send('Page.captureScreenshot', { format: 'png' })
        fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, 'office-fail.png'), Buffer.from(shot.result.data, 'base64'))
        console.error('screen at failure: office-fail.png; view:', await app.evaluate(`document.querySelector('[data-office-view]') ? 'office' : 'other'`))
        console.error('trace:', await app.evaluate(`JSON.stringify(window.__trace || [])`))
      } catch { /* the app may be gone */ }
    }
  } finally {
    if (app) app.kill()
    try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* temp */ }
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
