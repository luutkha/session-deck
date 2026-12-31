// E2E: Office mode (D101, D102, D103) against the built app, with a FAKE claude (no plan cost).
// Proves: the Office mode button and screen, "Start team" creates exactly ONE session per adviser role (a second start
// reuses them), each Office session is launched with its own MCP config + role prompt file, the shared Office MCP server
// gives each role its own tool list (decided by the headers in that session's config), a Tech Lead tool call reaches the
// task store and the Question hub, and the real person's answer is stored.
// D103 adds: the Tester's own tools and the request/report flow, the test-before-done gate, Jarvis building every
// adviser's knowledge from a folder, and the full Office setup screen (presets, role cards, always-consult pins).
// D104 adds: plan approval, dependencies, the task timeline and its drawer, releasing a hold, cancel and reopen, landing
// a developer's branch from the task card, the error banner, the phone answers page, the repo preselected in the New task
// form and the project memory reaching the next brief.
// D106 adds: the workflow prompt template the Tech Lead reads, its Setup editor, multi-repo tasks (one developer per repo)
// and OpenCode developers (an agent chosen when adding one, or the Developer settings default).
// D107 adds: a Cursor developer (a fake cursor-agent first on PATH, so the run also sees its launch line) and the files it
// gets in its own folder: .cursor/mcp.json with the Office server and .cursor/rules/sessiondeck-office.mdc, both out of git.
// D108 adds: an adviser template chooses its agent too; the BA switches to Cursor (its own folder and launch files), the
// Tech Lead can still ask it, a switch back to Claude replaces the session, and the choice is in the settings Export reads.
// Run: npx electron-vite build && node scripts/e2e-office.cjs   (screenshot: E2E_SHOT_DIR=<dir>)
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, writeShim } = require('./e2e-lib.cjs')

// The CDP port; overridable so two runs on one machine (another agent's suite, a parallel check) never attach to each
// other's window: a shared port is exactly how one run's app.kill() kills the other run's test.
const PORT = Number(process.env.E2E_CDP_PORT ?? 9471)
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

/** A request to the phone page as a phone makes it: no redirect followed, so the page's own status is what is read. */
function httpCall(url, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = body === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) }
    const req = http.request(url, { method, headers, timeout: 45000 }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }))
    })
    req.on('timeout', () => req.destroy(new Error('the phone page did not answer')))
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** A port nothing listens on any more: taken for a moment on 0, then released for the app to use. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

/** A port this run holds, so the app's own start on it must fail (the error banner's real cause). */
function holdPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '0.0.0.0', () => {
      resolve({ port: server.address().port, release: () => new Promise((done) => server.close(() => done())) })
    })
  })
}

/** A small git repo with one commit on main (D102: the office repo a developer gets a worktree of; D106: a named one). */
function makeRepo(root, name = 'my-app') {
  const repo = path.join(root, name)
  fs.mkdirSync(repo, { recursive: true })
  git(root, 'init', '-q', '-b', 'main', repo)
  // The office's merge makes a merge commit, which needs a committer identity; some machines have no global one.
  git(repo, 'config', 'user.email', 'e2e@example.com')
  git(repo, 'config', 'user.name', 'e2e')
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  return repo
}

function writeFakeClaude(binDir, argsDir) {
  writeShim(binDir, 'claude', 'fake-claude.js')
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

/**
 * D107: a fake `cursor-agent` first on PATH (the D81 suite's pattern): it records the exact launch line in a log file and
 * stays up like the TUI. Cursor is not signed in on this PC, and what Cursor itself does is out of scope for this suite.
 */
function writeFakeCursor(binDir, logFile) {
  writeShim(binDir, 'cursor-agent', 'fake-cursor.js')
  fs.writeFileSync(
    path.join(binDir, 'fake-cursor.js'),
    String.raw`const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2) }) + '\n')
process.stdout.write('fake cursor ready\r\n> ')
setInterval(() => {}, 1 << 30)
`
  )
}

/** D107: the launch lines the fake cursor-agent recorded, so the e2e reads how SessionDeck started Cursor. */
function cursorLaunches(logFile) {
  try {
    return fs
      .readFileSync(logFile, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}

// A fresh socket per call (`agent: false`): the Office MCP server closes idle keep-alive sockets after a few seconds,
// and a reused one makes the next POST fail with ECONNRESET. That is a transport detail, not an Office answer, so the
// suite must not see it as one.
async function rpcServer(server, method, params) {
  const url = new URL(server.url)
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  const text = await new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        agent: false,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': Buffer.byteLength(body),
          ...server.headers
        }
      },
      (response) => {
        let answer = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => { answer += chunk })
        response.on('end', () => resolve(answer))
      }
    )
    request.on('error', reject)
    request.end(body)
  })
  return text.length > 0 ? JSON.parse(text) : null
}

/** One Office role's MCP server (the key is "office"; Jarvis's config uses another server key). */
async function rpc(config, method, params) {
  return rpcServer(config.mcpServers.office, method, params)
}

/** The text a tools/call answered with, so a check reads the instruction Jarvis gets rather than raw JSON. */
function toolText(response) {
  const content = response?.result?.content
  if (!Array.isArray(content)) return ''
  return content.map((part) => (typeof part.text === 'string' ? part.text : '')).join('\n')
}

/** A port nothing already answers on: the asked one, else the next free one (a stale listener must not block a run). */
function pickPort(preferred) {
  return new Promise((resolve) => {
    const attempt = (port) => {
      if (port >= preferred + 40) {
        resolve(preferred)
        return
      }
      const server = net.createServer()
      server.once('error', () => attempt(port + 1))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(port)))
    }
    attempt(preferred)
  })
}

async function main() {
  const t = makeChecker()
  let app
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-office-'))
  const binDir = path.join(root, 'bin')
  const argsDir = path.join(root, 'args')
  // D107: the Cursor launch lines (the fake cursor-agent writes them) and the app's Cursor config dir, so the person's
  // real ~/.cursor is never touched. The env var must be set before the launch: the app inherits this process's env.
  const cursorLog = path.join(root, 'cursor-argv.log')
  const cursorHome = path.join(root, 'cursor-home')
  const worktreesRoot = path.join(root, 'wt')
  for (const dir of [binDir, argsDir]) fs.mkdirSync(dir)
  writeFakeClaude(binDir, argsDir)
  writeFakeCursor(binDir, cursorLog)
  process.env.PATH = binDir + path.delimiter + process.env.PATH
  process.env.SESSIONDECK_CURSOR_CONFIG_DIR = cursorHome
  // D105: the built app reads this file instead of running gh, so the issue import works without the network. launchApp
  // spawns the app with this process's environment, so setting it here (before the launch) is what the app sees.
  const ghIssuesFile = path.join(root, 'gh-issues.json')
  fs.writeFileSync(
    ghIssuesFile,
    JSON.stringify([
      {
        number: 7,
        title: 'Crash on empty CSV',
        body: 'Steps: export a report with no rows and the app crashes.',
        url: 'https://github.com/example/app/issues/7',
        labels: [{ name: 'bug' }]
      },
      {
        number: 9,
        title: 'Export loses the totals row',
        body: 'The exported CSV has no totals row at the end.',
        url: 'https://github.com/example/app/issues/9',
        labels: [{ name: 'enhancement' }]
      }
    ])
  )
  process.env.SESSIONDECK_E2E_GH_ISSUES_FILE = ghIssuesFile
  const js = (value) => JSON.stringify(value)

  try {
    app = await launchApp({ port: await pickPort(PORT) })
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
    // D141: New task, Setup and Settings are dialogs opened from the header; the board is under them, so every
    // step that clicks the board closes them first (the click helper uses real mouse coordinates).
    const pressEscape = async () => {
      await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    }
    // A closing dialog stays in the DOM while it animates out (data-state="closed"): only an OPEN one counts, and the
    // next click waits until the closing one is gone (its overlay would catch the click).
    const openDialog = async (button, marker, label) => {
      if (await ev(`!!document.querySelector('[${marker}][data-state="open"]')`)) return
      await closeDialogs()
      await click(`document.querySelector('[${button}]')`, label)
      const shown = await waitFor(() => ev(`document.querySelector('[${marker}][data-state="open"]') ? true : null`), 8000, 150)
      if (!shown) {
        // What took the click: the element under the button's centre, and any open popover or dialog layer.
        const seen = await ev(`(() => {
          const button = document.querySelector('[${button}]')
          if (!button) return 'button missing'
          const r = button.getBoundingClientRect()
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          const describe = (n) => n ? n.tagName + (n.id ? '#' + n.id : '') + ' ' + [...n.attributes].map((a) => a.name).filter((a) => a.startsWith('data-')).join(',') : 'none'
          const layers = [...document.querySelectorAll('[data-radix-popper-content-wrapper],[role="dialog"],[data-state="open"]')].map(describe).slice(0, 6)
          return 'disabled=' + button.disabled + ' at=' + describe(at) + ' layers=' + layers.join(' | ')
        })()`)
        throw new Error('dialog did not open: ' + label + ' (' + seen + ')')
      }
      await sleep(250)
    }
    const closeDialogs = async () => {
      for (let i = 0; i < 4 && (await ev(`!!document.querySelector('[role="dialog"][data-state="open"]')`)); i++) {
        await pressEscape()
        await sleep(300)
      }
      await waitFor(() => ev(`document.querySelector('[role="dialog"]') ? null : true`), 5000, 100)
    }
    const openNewTask = () => openDialog('data-office-open-new-task', 'data-office-new-task-dialog', 'New task button')
    const openSetup = () => openDialog('data-office-open-setup', 'data-office-setup-dialog', 'Setup button')
    const openSettings = () => openDialog('data-office-open-settings', 'data-office-settings-dialog', 'Settings button')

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
    // D118: Tester is ticket-bound only — Start team must not create a bare "Tester" session.
    await click(`[...document.querySelectorAll('[data-office-view] button')].find((b) => b.innerText.trim() === 'Start team')`, 'Start team')
    const team = await waitFor(async () => {
      const snap = await ev('window.api.officeState()')
      const singletons = snap.advisors.filter((a) => a.role !== 'tester')
      return singletons.length > 0 && singletons.every((a) => a.session !== undefined) ? snap : null
    }, 30000, 500)
    const singletonCount = team ? team.advisors.filter((a) => a.role !== 'tester').length : 0
    t.check(
      'D118: Start team gives each singleton adviser a session (Tester skipped)',
      !!team && singletonCount >= 4,
      team ? `singletons=${singletonCount}` : 'timeout'
    )

    // ---------- one main session per role: starting again reuses them
    const before = (await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole !== undefined).length
    await ev('window.api.officeStartAdvisors()')
    const after = (await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole !== undefined).length
    t.check('a second start does not create more sessions (one per singleton role)', before === after && before === singletonCount)
    const roles = (await ev('window.api.getStore()')).data.sessions.map((s) => s.officeRole).filter(Boolean).sort().join(',')
    t.check('D118: Start team sessions exclude bare tester', !roles.split(',').includes('tester'), roles)
    const bareTester = (await ev('window.api.getStore()')).data.sessions.some(
      (s) => s.officeRole === 'tester' && (s.name === 'Tester' || !String(s.name || '').includes(' · '))
    )
    t.check('D118: no session is named bare Tester', !bareTester)

    // ---------- launch files: each fake claude got --mcp-config and --append-system-prompt-file
    const launched = await waitFor(() => {
      const files = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))
      return files.length >= singletonCount ? files.map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8'))) : null
    }, 30000, 500)
    t.check('singleton Claude processes were launched', !!launched && launched.length >= singletonCount, `n=${(launched || []).length}`)
    const withMcp = (launched || []).filter((a) => a.includes('--mcp-config') && a.includes('--append-system-prompt-file'))
    t.check('every Office session got an MCP config and a role prompt file', withMcp.length === (launched || []).length && withMcp.length >= singletonCount)

    // ---------- the folder-trust question is answered for every Office session (otherwise they all sit on it)
    const trusted = await waitFor(
      () => (fs.readdirSync(argsDir).filter((f) => f.startsWith('trusted-')).length >= singletonCount ? true : null),
      30000,
      500
    )
    t.check('every Office session got its folder-trust question answered', !!trusted)

    // ---------- the shared MCP server tells roles apart by their config headers
    const configs = withMcp.map((a) => JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8')))
    const byRole = Object.fromEntries(configs.map((c) => [c.mcpServers.office.headers['x-office-role'], c]))
    const names = async (role) => (await rpc(byRole[role], 'tools/list', {})).result.tools.map((x) => x.name)
    const lead = await names('techlead')
    const analyst = await names('ba')
    t.check('the Tech Lead has the control tools', ['office_assign', 'office_create_developer', 'office_raise_question'].every((n) => lead.includes(n)))
    t.check(
      'D116: the BA can ask, list and raise Question hub items (not assign)',
      analyst.includes('office_ask') &&
        analyst.includes('office_raise_question') &&
        analyst.includes('office_list_questions') &&
        !analyst.includes('office_assign')
    )
    const noAuth = await fetch(byRole.techlead.mcpServers.office.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    t.check('the MCP server refuses a call without the token', noAuth.status === 401)

    // ---------- a Tech Lead tool call reaches the task store and the Question hub
    const call = (config, name, args) => rpc(config, 'tools/call', { name, arguments: args })
    const isError = (response) => response?.result?.isError === true || response?.error !== undefined
    // D110/D111: a new task goes to the PM first; the PM (not the person) hands it to the Tech Lead through the Office
    // MCP server, exactly as the real PM session would.
    const handoffToLead = (taskId, expected = 'Own this task and deliver it.') =>
      call(byRole.pm, 'office_handoff', { task_id: taskId, role: 'techlead', expected, constraints: '' })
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
      if (selector.startsWith('[data-office-task-')) await openNewTask()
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
    // D110: the person's task reaches the PM first (its note says so, its session shows the PM brief). Only the PM's
    // office_handoff gives the Tech Lead the full Tech Lead brief.
    const pmSession = (await ev('window.api.getStore()')).data.sessions.find((x) => x.officeRole === 'pm' && x.closedAt === undefined)
    const pmTyped = await waitFor(async () => {
      if (pmSession === undefined) return null
      const replay = await ev(`window.api.ptyReplay(${js(pmSession.id)})`)
      const text = typeof replay === 'string' ? replay : String(replay.data || '')
      const state = await ev('window.api.officeState()')
      const now = state.tasks.find((x) => x.id === sent?.id)
      return text.includes('Add dark mode') && now?.notes.some((n) => /Sent to PM/.test(n)) ? true : null
    }, 70000, 500)
    t.check('the task log says it went to the PM (and the PM session got its brief)', !!pmTyped)
    if (!pmTyped) {
      const replay = pmSession === undefined ? null : await ev(`window.api.ptyReplay(${js(pmSession.id)})`)
      const state = await ev('window.api.officeState()')
      console.log('DEBUG notes:', JSON.stringify(state.tasks.find((x) => x.title === 'Add dark mode')?.notes))
      console.log('DEBUG PM replay tail:', JSON.stringify(String(replay?.data || replay || '').slice(-500)))
    }
    const handoffAdd = sent === null ? null : await handoffToLead(sent.id, 'Plan and deliver the dark mode toggle.')
    const leadSession = (await ev('window.api.getStore()')).data.sessions.find((x) => x.officeRole === 'techlead')
    const typed = await waitFor(async () => {
      const replay = await ev(`window.api.ptyReplay(${js(leadSession.id)})`)
      return /New task from the user/.test(typeof replay === 'string' ? replay : replay.data || '') ? true : null
    }, 70000, 500)
    t.check('the Tech Lead session received the task prompt', !!typed, isError(handoffAdd) ? toolText(handoffAdd) : '')
    if (!typed) {
      const replay = await ev(`window.api.ptyReplay(${js(leadSession.id)})`)
      const state = await ev('window.api.officeState()')
      console.log('DEBUG notes:', JSON.stringify(state.tasks.find((x) => x.title === 'Add dark mode')?.notes))
      console.log('DEBUG replay tail:', JSON.stringify(String(replay.data || replay).slice(-500)))
    }
    const cleared = await waitFor(() => ev(`document.querySelector('[data-office-new-task-dialog][data-state="open"]') ? null : true`), 120000, 500)
    t.check('D141: the New task dialog closes after sending', cleared === true)
    await openNewTask()
    const emptyAgain = await ev(`document.querySelector('[data-office-task-title]')?.value === ''`)
    t.check('D141: the reopened New task form is empty after a send', emptyAgain === true)
    // A draft survives closing the dialog without sending.
    await typeInto('[data-office-task-title]', 'Draft kept')
    await closeDialogs()
    await openNewTask()
    const draftKept = await ev(`document.querySelector('[data-office-task-title]')?.value`)
    t.check('D141: closing the New task dialog keeps the draft', draftKept === 'Draft kept', String(draftKept))
    await ev(`(() => { const n = document.querySelector('[data-office-task-title]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(n, ''); n.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await sleep(200)
    await closeDialogs()

    // ======================================================================== D102 (Office v2)
    const replayOf = async (sessionId) => {
      const replay = await ev(`window.api.ptyReplay(${js(sessionId)})`)
      return typeof replay === 'string' ? replay : String(replay.data || '')
    }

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
    // D110: Retry resends the task's LAST step to the session that step went to (here the PM's handoff brief to the
    // Tech Lead, or the PM brief itself before a handoff).
    const retryStep = (await ev('window.api.officeState()')).tasks.find((x) => x.id === sent.id)?.lastStep
    const retrySession = retryStep?.sessionId ?? leadSession.id
    const retried = await waitFor(async () => {
      if ((await replayOf(retrySession)).includes('Retry of the last step')) return 'terminal'
      const queued = (await ev('window.api.getStore()')).data.sessions.find((s) => s.id === retrySession)?.queue ?? []
      return queued.some((item) => item.text.includes('Retry of the last step')) ? 'queue' : null
    }, 30000, 500)
    t.check('D102: right-click > Retry resends the task\'s last step to its session', !!retried, `${retryStep?.label ?? '(none)'} -> ${retrySession} (${String(retried)})`)

    // ---------- a finished user task needs a report; the person is notified and can read it later
    const noReport = await call(byRole.techlead, 'office_set_task_status', { task_id: sent.id, status: 'done' })
    t.check('D102: closing a user task without a report is refused', isError(noReport) || /report/i.test(JSON.stringify(noReport)))
    const withReport = await call(byRole.techlead, 'office_set_task_status', { task_id: sent.id, status: 'done', report: '# Dark mode\n\nAdded a toggle in settings; it is remembered.\n\n## Tests\n- unit tests pass' })
    t.check('D102: closing it with a report works', !isError(withReport), JSON.stringify(withReport).slice(0, 300))
    snap = await ev('window.api.officeState()')
    const doneTask = snap.tasks.find((x) => x.id === sent.id)
    t.check('D102: the task is done with an unread report', doneTask?.status === 'done' && doneTask.report?.read === false)
    // D145: completion reports keep an inbox badge but no longer play the office-report sound.
    await sleep(600)
    const reportSounded = await ev(`window.__sounds.some((s) => s.event === 'office-report')`)
    t.check('D145: a completion report does not play the report sound', reportSounded === false)
    // D145: Reports/Metrics stay collapsed until the person opens them.
    const reportsCollapsed = await ev(`document.querySelector('[data-office-reports-body]') ? false : true`)
    t.check('D145: Reports starts collapsed', reportsCollapsed === true)
    await click(`document.querySelector('[data-office-reports-toggle]')`, 'expand Reports')
    await waitFor(() => ev(`document.querySelector('[data-office-reports-body]') ? true : null`), 8000, 200)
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
    await openSetup()
    const roleItem = await waitFor(() => ev(`!!document.querySelector('[data-office-role-card="custom-qa"]') || null`), 8000, 200)
    t.check('D102: the template editor lists the custom role', !!roleItem)
    await closeDialogs()

    // ---------- Office sessions never play attention sounds
    const officeIds = new Set((await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole !== undefined).map((s) => s.id))
    const officeSessionSounds = (await ev('window.__sounds')).filter((s) => officeIds.has(s.sessionId))
    t.check('D102: no attention sound came from an Office session', officeSessionSounds.length === 0, JSON.stringify(officeSessionSounds))

    // ======================================================================== D103 (Office v3)
    const d103Store = async () => (await ev('window.api.getStore()')).data
    const waitRunning = (sessionId) => waitFor(async () => ((await ev('window.api.getStore()')).runtime || []).find((r) => r.sessionId === sessionId)?.run === 'running' ? true : null, 30000, 400)
    // A fresh fake claude answers its trust menu before it reads input: wait until it is ready, then assign work.
    const waitReady = (sessionId) => waitFor(async () => (/fake claude ready/.test(await replayOf(sessionId)) ? true : null), 30000, 300)
    // The setup Save is disabled while the hook is busy or nothing changed: wait for it instead of clicking a dead button.
    const saveSetup = async (label) => {
      await waitFor(() => ev(`(() => { const button = document.querySelector('[data-office-setup-save]'); return button && !button.disabled ? true : null })()`), 8000, 200)
      await click(`document.querySelector('[data-office-setup-save]')`, label)
    }

    // ---------- D103: Tester tools appear after a ticket-bound Tester is created (not on Start team)
    t.check('D103: the Tech Lead can request a test', lead.includes('office_request_test'), lead.join(','))

    // ---------- a task, a developer, a test request, and the Tester's verdict on the task card
    const flowCreated = await call(byRole.techlead, 'office_create_task', { title: 'Build the pricing page', description: 'Three plans and a yearly toggle.', repo_id: officeRepo.id })
    snap = await ev('window.api.officeState()')
    const flowTask = snap.tasks.find((x) => x.title === 'Build the pricing page')
    t.check('D103: the Tech Lead creates a task to test', !!flowTask && !isError(flowCreated), JSON.stringify(flowCreated).slice(0, 250))
    const flowDevCreated = await call(byRole.techlead, 'office_create_developer', { name: 'Linus', repo_id: officeRepo.id })
    const flowDev = await waitFor(async () => (await d103Store()).sessions.find((s) => s.officeRole === 'developer' && s.name === 'Linus') || null, 15000, 300)
    t.check('D103: office_create_developer makes the developer', !isError(flowDevCreated) && !!flowDev, JSON.stringify(flowDevCreated).slice(0, 250))
    await waitRunning(flowDev.id)
    await waitReady(flowDev.id)
    const assigned = await call(byRole.techlead, 'office_assign', { task_id: flowTask.id, developer: 'Linus' })
    const requested = await call(byRole.techlead, 'office_request_test', { task_id: flowTask.id })
    t.check('D103: the Tech Lead assigns the task and asks the Tester', !isError(assigned) && !isError(requested), JSON.stringify({ assigned, requested }).slice(0, 400))
    const testerSession = await waitFor(async () => {
      const sessions = (await d103Store()).sessions.filter((s) => s.officeRole === 'tester')
      const named = sessions.find((s) => String(s.name || '').includes(' · '))
      return named || sessions[0] || null
    }, 15000, 300)
    t.check(
      'D118: request_test creates Tester · <suffix>, not bare Tester',
      !!testerSession && String(testerSession.name || '').includes(' · ') && testerSession.name !== 'Tester',
      testerSession?.name
    )
    // Reload MCP configs so byRole.tester points at the new ticket-bound session.
    const reloadOfficeConfigs = () => {
      const files = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))
      return files
        .map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8')))
        .filter((a) => a.includes('--mcp-config'))
        .map((a) => JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8')))
    }
    const testerMcp = await waitFor(() => {
      const match = reloadOfficeConfigs().find(
        (c) => c.mcpServers?.office?.headers?.['x-office-session'] === testerSession.id
      )
      return match?.mcpServers?.office ? match : null
    }, 30000, 500)
    t.check('D118: ticket Tester MCP config available', !!testerMcp)
    if (testerMcp) byRole.tester = testerMcp
    const testerTools = byRole.tester ? await names('tester') : []
    t.check(
      'D103: the Tester has office_test_report and no task-control tools',
      testerTools.includes('office_test_report') &&
        !testerTools.includes('office_assign') &&
        !testerTools.includes('office_create_task'),
      testerTools.join(',')
    )
    // office_request_test sends the Tester the developer's session cwd (its worktree folder).
    const devFolder = flowDev?.cwd
    const testerPrompt = await waitFor(async () => {
      if (testerSession === null) return null
      const replay = await replayOf(testerSession.id)
      const folderSeen = devFolder === undefined || replay.toLowerCase().includes(devFolder.toLowerCase())
      return replay.includes('[Office] Test task') && folderSeen ? true : null
    }, 60000, 500)
    t.check('D103: the Tester gets the task and the developer folder', !!testerPrompt, devFolder)
    const failedReport = await call(byRole.tester, 'office_test_report', { task_id: flowTask.id, verdict: 'fail', summary: 'npm test: 2 failures in pricing.test.ts.' })
    t.check('D103: the Tester can report a failure', !isError(failedReport), JSON.stringify(failedReport).slice(0, 250))
    snap = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.tasks.find((x) => x.id === flowTask.id)?.test?.verdict === 'fail' ? state : null
    }, 8000, 250)
    t.check('D103: the failed verdict is stored on the task', snap?.tasks.find((x) => x.id === flowTask.id)?.test?.verdict === 'fail')
    const failCard = await waitFor(() => ev(`(() => { const card = document.querySelector('[data-office-task=${js(flowTask.id)}]'); return card && card.querySelector('[data-office-task-test="fail"]') ? true : null })()`), 8000, 250)
    t.check('D103: the task card shows the failing test', !!failCard)
    const passedReport = await call(byRole.tester, 'office_test_report', { task_id: flowTask.id, verdict: 'pass', summary: 'npm test: all 42 pass after the fix.', commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }] })
    t.check('D103: the Tester can report a pass', !isError(passedReport), JSON.stringify(passedReport).slice(0, 250))
    snap = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.tasks.find((x) => x.id === flowTask.id)?.test?.verdict === 'pass' ? state : null
    }, 8000, 250)
    t.check('D103: the passing verdict replaces the failure', snap?.tasks.find((x) => x.id === flowTask.id)?.test?.verdict === 'pass')
    const passCard = await waitFor(() => ev(`(() => { const card = document.querySelector('[data-office-task=${js(flowTask.id)}]'); return card && card.querySelector('[data-office-task-test="pass"]') ? true : null })()`), 8000, 250)
    t.check('D103: the task card shows the passing test', !!passCard)

    // ---------- the test gate: a developer's task cannot be done without a passing test
    snap = await ev('window.api.officeState()')
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflow: { ...snap.settings.workflow, testBeforeDone: true } })})`)
    t.check('D103: the workflow can require a test before done', snap.settings.workflow.testBeforeDone === true)
    await call(byRole.techlead, 'office_create_task', { title: 'Add invoice totals', description: 'Total each invoice line.', repo_id: officeRepo.id })
    snap = await ev('window.api.officeState()')
    const gateTask = snap.tasks.find((x) => x.title === 'Add invoice totals')
    t.check('D103: the gate task exists', !!gateTask)
    const gateDevCreated = await call(byRole.techlead, 'office_create_developer', { name: 'Grace', repo_id: officeRepo.id })
    const gateDev = await waitFor(async () => (await d103Store()).sessions.find((s) => s.officeRole === 'developer' && s.name === 'Grace') || null, 15000, 300)
    t.check('D103: the gate task has its developer', !isError(gateDevCreated) && !!gateDev)
    await waitRunning(gateDev.id)
    await waitReady(gateDev.id)
    await call(byRole.techlead, 'office_assign', { task_id: gateTask.id, developer: 'Grace' })
    const noTest = await call(byRole.techlead, 'office_set_task_status', { task_id: gateTask.id, status: 'done' })
    t.check('D103: done is refused while the developer task has no passing test',
      isError(noTest) || /office_request_test|passing test|Tester/i.test(JSON.stringify(noTest)), JSON.stringify(noTest).slice(0, 300))
    await call(byRole.tester, 'office_test_report', { task_id: gateTask.id, verdict: 'pass', summary: 'npm test: 42 passing.', commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }] })
    const withTest = await call(byRole.techlead, 'office_set_task_status', { task_id: gateTask.id, status: 'done' })
    t.check('D103: after the passing report the Tech Lead can close it', !isError(withTest), JSON.stringify(withTest).slice(0, 300))
    snap = await ev('window.api.officeState()')
    t.check('D103: the gate task is done', snap.tasks.find((x) => x.id === gateTask.id)?.status === 'done')

    // ---------- Jarvis builds every adviser's knowledge from the office repo folder
    // Build from the path the Office row knows (Code mode resolves it), so the row and the build agree on the folder.
    const knowledgeFolder = officeRepo.path
    const buildAsked = await ev(`window.api.officeBuildKnowledge(${js(knowledgeFolder)}).then(() => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    t.check('D103: Build knowledge asks Jarvis', buildAsked.ok === true, JSON.stringify(buildAsked).slice(0, 250))
    const jarvisSession = await waitFor(async () => (await d103Store()).sessions.find((s) => s.role === 'jarvis') || null, 30000, 500)
    t.check('D103: Build knowledge starts Jarvis', !!jarvisSession)
    const jarvisPrompt = jarvisSession === null ? null : await waitFor(async () => {
      const replay = await replayOf(jarvisSession.id)
      return /Build the Office knowledge/.test(replay) ? true : null
    }, 60000, 500)
    t.check('D103: Jarvis receives the build instruction', !!jarvisPrompt)
    // Jarvis's file uses the "sessiondeck" server key; the Office sessions' files use "office".
    const jarvisConfig = await waitFor(() => {
      for (const file of fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))) {
        const argv = JSON.parse(fs.readFileSync(path.join(argsDir, file), 'utf8'))
        const at = argv.indexOf('--mcp-config')
        if (at < 0) continue
        try {
          const config = JSON.parse(fs.readFileSync(argv[at + 1], 'utf8'))
          if (config.mcpServers?.sessiondeck !== undefined) return config.mcpServers.sessiondeck
        } catch { /* the file may be rewritten: read the next one */ }
      }
      return null
    }, 15000, 300)
    t.check('D103: Jarvis launched with its own MCP config', !!jarvisConfig)
    const build = await rpcServer(jarvisConfig, 'tools/call', { name: 'office_build_knowledge', arguments: { folder: knowledgeFolder } })
    const instruction = toolText(build)
    t.check('D103: office_build_knowledge lists every active adviser hub and office_knowledge_done',
      !isError(build) && ['techlead', 'ba', 'sa', 'tester'].every((role) => instruction.includes(`(${role}): hub \``)) && instruction.includes('office_knowledge_done') && !instruction.includes('(dba): hub'),
      instruction.slice(0, 300))
    const buildingEntry = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.knowledge.find((k) => k.folder.toLowerCase() === knowledgeFolder.toLowerCase() && k.status === 'building') || null
    }, 8000, 250)
    t.check('D103: the knowledge entry is building', !!buildingEntry)
    await openSetup()
    const buildingRow = await waitFor(() => ev(`(() => { const row = document.querySelector('[data-office-repo=${js(officeRepo.id)}]'); return row && row.querySelector('[data-office-knowledge-status="building"]') ? true : null })()`), 8000, 250)
    t.check('D103: the repo row shows Jarvis building the knowledge', !!buildingRow)
    const buildAgain = await ev(`window.api.officeBuildKnowledge(${js(knowledgeFolder)}).then(() => 'asked', (e) => String((e && e.message) || e))`)
    t.check('D103: a second build while building is refused', /already building/i.test(buildAgain), buildAgain)
    const done = await rpcServer(jarvisConfig, 'tools/call', { name: 'office_knowledge_done', arguments: { folder: knowledgeFolder, summary: 'Wrote overview notes.' } })
    t.check('D103: office_knowledge_done is accepted', !isError(done), toolText(done).slice(0, 250))
    const readyEntry = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.knowledge.find((k) => k.folder.toLowerCase() === knowledgeFolder.toLowerCase() && k.status === 'ready') || null
    }, 8000, 250)
    t.check('D103: the knowledge entry is ready', !!readyEntry)
    const readyRow = await waitFor(() => ev(`(() => { const row = document.querySelector('[data-office-repo=${js(officeRepo.id)}]'); const status = row && row.querySelector('[data-office-knowledge-status="ready"]'); return status && /Knowledge built/.test(status.innerText) ? true : null })()`), 8000, 250)
    t.check('D103: the repo row says the knowledge is built', !!readyRow)

    // ---------- the Office setup screen: presets, role cards, the Tester's job description and the pin
    await openSetup()
    const setupScreen = await waitFor(() => ev(`(() => {
      const current = document.querySelector('[data-office-preset-current]')
      const pressed = [...document.querySelectorAll('[data-office-preset][aria-pressed="true"]')].map((n) => n.getAttribute('data-office-preset'))
      return {
        presets: [...document.querySelectorAll('[data-office-preset]')].map((n) => n.getAttribute('data-office-preset')),
        current: current ? current.getAttribute('data-office-preset-current') : null,
        pressed,
        cards: ['techlead', 'ba', 'sa', 'dba', 'tester'].filter((role) => document.querySelector('[data-office-role-card="' + role + '"]'))
      }
    })()`), 8000, 200)
    t.check('D103: the setup screen shows the three presets and marks the current workflow',
      !!setupScreen && ['lean', 'standard', 'full'].every((id) => setupScreen.presets.includes(id)) && setupScreen.current !== null &&
      (setupScreen.current === 'custom' ? setupScreen.pressed.length === 0 : setupScreen.pressed.length === 1 && setupScreen.pressed[0] === setupScreen.current),
      JSON.stringify(setupScreen))
    t.check('D103: the setup screen has a card for every built-in adviser', !!setupScreen && setupScreen.cards.length === 5, setupScreen?.cards.join(','))
    await click(`document.querySelector('[data-office-preset="lean"]')`, 'Lean preset')
    await saveSetup('Save the Lean preset')
    const lean = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.settings.workflow.disabledRoles.length === 4 ? state : null
    }, 15000, 300)
    const leanRoles = lean ? lean.advisors.map((a) => a.role) : []
    // D110: Lean keeps the PM as the first hop, then the Tech Lead (plus any custom adviser).
    t.check('D103: the Lean preset leaves the PM and the Tech Lead (and custom advisers)',
      !!lean && leanRoles.includes('pm') && leanRoles.includes('techlead') &&
        leanRoles.every((role) => role === 'pm' || role === 'techlead' || role.startsWith('custom-')), leanRoles.join(','))
    await click(`document.querySelector('[data-office-preset="standard"]')`, 'Standard preset')
    await saveSetup('Save the Standard preset')
    const standard = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.settings.workflow.disabledRoles.length === 0 ? state : null
    }, 15000, 300)
    const standardRoles = standard ? standard.advisors.map((a) => a.role) : []
    t.check('D103: the Standard preset brings ba, sa, dba and tester back',
      ['ba', 'sa', 'dba', 'tester'].every((role) => standardRoles.includes(role)), standardRoles.join(','))
    await click(`document.querySelector('[data-office-role-edit="tester"]')`, 'Edit the Tester card')
    const testerJob = await waitFor(() => ev(`(() => { const field = document.querySelector('[data-office-role-dialog] [data-office-role-prompt]'); return field && field.value.length > 0 ? true : null })()`), 8000, 200)
    t.check('D103: the Tester card opens its job description', !!testerJob)
    await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(400)
    await click(`document.querySelector('[data-office-pipeline-adviser="ba"]')`, 'Pin the BA adviser')
    await saveSetup('Save the pin')
    const pinned = await waitFor(async () => {
      const state = await ev('window.api.officeState()')
      return state.settings.workflow.intake.includes('ba') ? state : null
    }, 15000, 300)
    t.check('D103: pinning an adviser saves it as always consulted', !!pinned, pinned?.settings.workflow.intake.join(','))
    await closeDialogs()
    const teamShown = await waitFor(() => ev(`document.querySelector('[role="dialog"]') ? null : true`), 8000, 200)
    t.check('D103: the Team screen is back at the end', !!teamShown)

    // ======================================================================== D104 (Office v4)
    const office = () => ev('window.api.officeState()')
    const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
    const squeeze = (value) => String(value ?? '').replace(/\s+/g, '')
    /** What a session's terminal shows, even when the terminal wrapped the line (a long phrase survives the wrap). */
    const replayHas = async (sessionId, phrase) => {
      const replay = await replayOf(sessionId)
      return norm(replay).includes(norm(phrase)) || squeeze(replay).includes(squeeze(phrase))
    }
    const taskByTitle = async (title) => (await office()).tasks.find((x) => x.title === title)
    const questionSounds = () => ev(`window.__sounds.filter((s) => s.event === 'office-question').length`)
    // The D103 developer with its own worktree (Linus was created by D103, so its folder-trust question is answered).
    const d104Store = (await ev('window.api.getStore()')).data
    const workDev = d104Store.sessions.find((s) => s.officeRole === 'developer' && s.name === 'Linus')
    const workTree = workDev && (d104Store.worktrees || []).find((w) => w.id === workDev.worktreeId)

    // ---------- plan approval: no developer before the person approves the plan
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflow: { ...snap.settings.workflow, approvePlan: true } })})`)
    t.check('D104: the plan approval switch can be turned on', snap.settings.workflow.approvePlan === true)
    const planTaskMade = await call(byRole.techlead, 'office_create_task', {
      title: 'Approve the plan first',
      description: 'A task whose plan the person decides on before a developer starts.',
      repo_id: officeRepo.id
    })
    const planTask = await waitFor(() => taskByTitle('Approve the plan first'), 10000, 250)
    t.check('D104: the plan task exists', !!planTask, toolText(planTaskMade).slice(0, 200))
    const planRefused = await call(byRole.techlead, 'office_create_developer', { name: 'PlanDev', task_id: planTask.id })
    t.check('D104: office_create_developer is refused while the plan waits',
      isError(planRefused) && /plan/i.test(toolText(planRefused)), toolText(planRefused).slice(0, 200))
    const soundsBeforePlan = await questionSounds()
    const planSent = await call(byRole.techlead, 'office_submit_plan', {
      task_id: planTask.id,
      plan: '1. Add the settings toggle.\n2. Cover it with a test.\n3. Update the docs.'
    })
    t.check('D104: office_submit_plan is accepted', !isError(planSent), toolText(planSent).slice(0, 250))
    snap = await waitFor(async () => {
      const state = await office()
      return state.tasks.find((x) => x.id === planTask.id)?.plan?.status === 'waiting' ? state : null
    }, 10000, 250)
    t.check('D104: the plan waits for the person', snap?.tasks.find((x) => x.id === planTask.id)?.plan?.status === 'waiting')
    const planSound = await waitFor(async () => ((await questionSounds()) > soundsBeforePlan ? true : null), 8000, 200)
    t.check('D104: a waiting plan plays the Office question sound', !!planSound, `${soundsBeforePlan} -> ${await questionSounds()}`)
    const feedback = await ev(`window.api.officePlanFeedback(${js(planTask.id)}, 'Smaller steps')`)
    const askedChange = feedback.tasks.find((x) => x.id === planTask.id)?.plan
    t.check('D104: plan feedback makes the plan changes-requested', askedChange?.status === 'changes-requested' && askedChange.feedback === 'Smaller steps', JSON.stringify(askedChange))
    const feedbackTyped = await waitFor(async () => ((await replayHas(leadSession.id, 'Smaller steps')) ? true : null), 30000, 400)
    t.check('D104: the Tech Lead receives the plan feedback', !!feedbackTyped)
    const planSentAgain = await call(byRole.techlead, 'office_submit_plan', {
      task_id: planTask.id,
      plan: '1. Smaller steps: the settings toggle.\n2. A test for it.'
    })
    t.check('D104: the revised plan can be submitted again', !isError(planSentAgain), toolText(planSentAgain).slice(0, 250))
    const planApproved = await ev(`window.api.officeTaskAction(${js(planTask.id)}, 'approve-plan')`)
    t.check('D104: approve-plan makes the plan approved',
      planApproved.tasks.find((x) => x.id === planTask.id)?.plan?.status === 'approved')
    const approvedTold = await waitFor(async () => ((await replayHas(leadSession.id, 'approved your plan')) ? true : null), 30000, 400)
    t.check('D104: the Tech Lead is told the plan was approved', !!approvedTold)
    const planDevMade = await call(byRole.techlead, 'office_create_developer', { name: 'PlanDev', task_id: planTask.id })
    t.check('D104: after approval office_create_developer with that task is accepted', !isError(planDevMade), toolText(planDevMade).slice(0, 250))
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflow: { ...snap.settings.workflow, approvePlan: false } })})`)
    t.check('D104: the plan approval switch can be turned off again', snap.settings.workflow.approvePlan === false)

    // ---------- dependencies: B cannot start before A is done
    const madeA = await call(byRole.techlead, 'office_create_task', { title: 'Task A: schema first', description: 'The database schema the API needs.' })
    const taskA = await waitFor(() => taskByTitle('Task A: schema first'), 10000, 250)
    const madeB = await call(byRole.techlead, 'office_create_task', {
      title: 'Task B: the API after it',
      description: 'Depends on the schema.',
      depends_on: [taskA.id]
    })
    const taskB = await waitFor(() => taskByTitle('Task B: the API after it'), 10000, 250)
    t.check('D104: a task can name the task it depends on', !isError(madeA) && !isError(madeB) && !!taskA && !!taskB, toolText(madeB).slice(0, 200))
    t.check('D104: the dependency shows as blockedBy', (taskB?.blockedBy ?? []).includes(taskA.id), JSON.stringify(taskB?.blockedBy))
    const blockedAssign = await call(byRole.techlead, 'office_assign', { task_id: taskB.id, developer: 'Linus' })
    t.check('D104: office_assign refuses a blocked task', isError(blockedAssign) && /blocked/i.test(toolText(blockedAssign)), toolText(blockedAssign).slice(0, 200))
    const closedA = await call(byRole.techlead, 'office_set_task_status', { task_id: taskA.id, status: 'done' })
    t.check('D104: a sub-task closes without a report', !isError(closedA), toolText(closedA).slice(0, 200))
    const assignAfterA = await call(byRole.techlead, 'office_assign', { task_id: taskB.id, developer: 'Linus' })
    t.check('D104: once A is done B can be assigned', !isError(assignAfterA) && !/blocked/i.test(toolText(assignAfterA)), toolText(assignAfterA).slice(0, 200))

    // ---------- the task timeline, and the details drawer that shows it
    snap = await office()
    const taskBEvents = snap.tasks.find((x) => x.id === taskB.id)?.events ?? []
    t.check("D104: the timeline has 'Created' and a 'Status:' line",
      taskBEvents.some((e) => /^Created/.test(e.text)) && taskBEvents.some((e) => /^Status:/.test(e.text)),
      JSON.stringify(taskBEvents.map((e) => e.text)))
    await click(`document.querySelector('[data-office-task=${js(taskB.id)}]')`, 'task B card')
    const drawerText = await waitFor(() => ev(`(() => {
      const drawer = document.querySelector('[data-office-task-drawer]')
      if (!drawer) return null
      const timeline = drawer.querySelector('[data-office-drawer-timeline]')
      return timeline && /Created/.test(timeline.innerText) && /Status:/.test(timeline.innerText) ? timeline.innerText : null
    })()`), 8000, 200)
    t.check('D104: clicking a card opens the details drawer with its timeline', !!drawerText, String(drawerText ?? '').slice(0, 160))
    await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    const drawerClosed = await waitFor(() => ev(`!document.querySelector('[data-office-task-drawer]')`), 8000, 200)
    t.check('D104: the details drawer closes', drawerClosed === true)

    // ---------- release a hold without answers
    await call(byRole.techlead, 'office_create_task', { title: 'Task C: release the hold', description: 'Someone must decide, and the person passes.' })
    const taskC = await waitFor(() => taskByTitle('Task C: release the hold'), 10000, 250)
    const raisedC = await call(byRole.techlead, 'office_raise_question', {
      task_id: taskC.id,
      question: 'Which colour is the accent?',
      context: 'Asked the BA: the brand colour is the person\'s own call.'
    })
    const questionC = (await office()).questions.find((q) => q.task === taskC.id && q.status === 'open')
    const heldC = (await office()).tasks.find((x) => x.id === taskC.id)
    t.check('D104: a raised question puts the task on hold',
      !isError(raisedC) && !!questionC && heldC?.status === 'pending-question', `${heldC?.status} ${toolText(raisedC).slice(0, 120)}`)
    const releasedC = await ev(`window.api.officeTaskAction(${js(taskC.id)}, 'release')`)
    const taskCAfter = releasedC.tasks.find((x) => x.id === taskC.id)
    const questionCAfter = releasedC.questions.find((q) => q.id === questionC?.id)
    t.check('D104: release puts the task back to its earlier status', taskCAfter?.status === 'planning', taskCAfter?.status)
    t.check('D104: release withdraws the open question', questionCAfter?.status === 'withdrawn', questionCAfter?.status)
    const releasedTold = await waitFor(async () => ((await replayHas(leadSession.id, 'released the hold')) ? true : null), 30000, 400)
    t.check('D104: the Tech Lead is told the hold was released', !!releasedTold)

    // ---------- cancel withdraws the questions, and a cancelled task can be reopened
    await call(byRole.techlead, 'office_create_task', { title: 'Task D: cancel and reopen', description: 'Cancelled by mistake.' })
    const taskD = await waitFor(() => taskByTitle('Task D: cancel and reopen'), 10000, 250)
    await call(byRole.techlead, 'office_raise_question', {
      task_id: taskD.id,
      question: 'Do we still want this?',
      context: 'The whole team asked; only the person can decide.'
    })
    const questionD = (await office()).questions.find((q) => q.task === taskD.id && q.status === 'open')
    const cancelledD = await ev(`window.api.officeTaskAction(${js(taskD.id)}, 'cancel')`)
    const cancelledTask = cancelledD.tasks.find((x) => x.id === taskD.id)
    const questionDAfter = cancelledD.questions.find((q) => q.id === questionD?.id)
    t.check('D104: cancelling a held task withdraws its question',
      cancelledTask?.status === 'cancelled' && questionDAfter?.status === 'withdrawn', `${cancelledTask?.status} / ${questionDAfter?.status}`)
    const reopenedD = await ev(`window.api.officeTaskAction(${js(taskD.id)}, 'reopen')`)
    t.check('D104: reopen puts a cancelled task back in planning',
      reopenedD.tasks.find((x) => x.id === taskD.id)?.status === 'planning', reopenedD.tasks.find((x) => x.id === taskD.id)?.status)

    // ---------- land: the developer's branch merged into its base from the task card
    await call(byRole.techlead, 'office_create_task', { title: 'Task E: land the work', description: 'A commit the merge must bring.', repo_id: officeRepo.id })
    const taskE = await waitFor(() => taskByTitle('Task E: land the work'), 10000, 250)
    const assignE = await call(byRole.techlead, 'office_assign', { task_id: taskE.id, developer: 'Linus' })
    const assignedE = (await office()).tasks.find((x) => x.id === taskE.id)
    t.check('D104: the land task is assigned to the developer that has a worktree',
      !isError(assignE) && !!workTree && !!assignedE?.worktreeId && assignedE.worktreeId === workDev.worktreeId, `${assignedE?.worktreeId}`)
    fs.writeFileSync(path.join(workTree.path, 'LANDED.md'), 'the landing note\n')
    git(workTree.path, 'add', 'LANDED.md')
    git(workTree.path, 'commit', '-q', '-m', 'Add the landing note')
    const reviewE = await call(byRole.techlead, 'office_set_task_status', { task_id: taskE.id, status: 'review' })
    t.check('D104: the finished work goes to review', !isError(reviewE), toolText(reviewE).slice(0, 200))
    const landedE = await ev(`window.api.officeTaskAction(${js(taskE.id)}, 'land')`)
    const landedTask = landedE.tasks.find((x) => x.id === taskE.id)
    t.check('D104: land merges the developer branch and records it', !!landedTask?.landed, landedTask?.landed?.message)
    const baseLog = git(repo, 'log', '--format=%s', 'main').split('\n')
    t.check('D104: the base branch contains the committed file',
      fs.existsSync(path.join(repo, 'LANDED.md')) && baseLog.includes('Add the landing note'), baseLog.slice(0, 3).join(' | '))

    // ---------- the error banner: a real failure the person sees until dismissed
    const occupied = await holdPort()
    snap = await office()
    const withTakenPort = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, remoteAnswers: { enabled: true, port: occupied.port } })})`)
    t.check('D104: a phone page that cannot start is an error on the Office screen', withTakenPort.errors.length >= 1,
      withTakenPort.errors.map((e) => `${e.where}: ${e.message}`).join(' | ').slice(0, 300))
    const errorBanner = await waitFor(() => ev(`!!document.querySelector('[data-office-errors]')`), 8000, 200)
    t.check('D104: the error banner shows', !!errorBanner)
    await click(`document.querySelector('[data-office-dismiss-errors]')`, 'Dismiss errors')
    const bannerGone = await waitFor(() => ev(`!document.querySelector('[data-office-errors]')`), 8000, 200)
    t.check('D104: dismissing clears the banner', bannerGone === true)
    const dismissed = await ev('window.api.officeDismissErrors()')
    t.check('D104: officeDismissErrors returns a snapshot with no errors', dismissed.errors.length === 0, String(dismissed.errors.length))
    await occupied.release()

    // ---------- the phone answers page
    await call(byRole.techlead, 'office_create_task', { title: 'Task F: the phone question', description: 'Answered from a phone.' })
    const taskF = await waitFor(() => taskByTitle('Task F: the phone question'), 10000, 250)
    await call(byRole.techlead, 'office_raise_question', {
      task_id: taskF.id,
      question: 'Which accent colour for the phone page?',
      context: 'Asked the BA; the colour is the person\'s choice.'
    })
    const questionF = (await office()).questions.find((q) => q.task === taskF.id && q.status === 'open')
    t.check('D104: the phone question is open', !!questionF)
    const phonePort = await freePort()
    snap = await office()
    const remoteOn = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, remoteAnswers: { enabled: true, port: phonePort } })})`)
    t.check('D104: the phone page starts and shows its links', remoteOn.remote.enabled === true && remoteOn.remote.urls.length > 0,
      JSON.stringify(remoteOn.remote).slice(0, 255))
    const token = new URL(remoteOn.remote.urls[0]).searchParams.get('t')
    const page = await httpCall(`http://127.0.0.1:${phonePort}/?t=${encodeURIComponent(String(token))}`)
    t.check('D104: the phone page lists the open question',
      page.status === 200 && page.body.includes('Which accent colour for the phone page?'), `${page.status} ${page.body.slice(0, 120)}`)
    const wrongToken = await httpCall(`http://127.0.0.1:${phonePort}/?t=not-the-token`)
    t.check('D104: the phone page refuses a wrong token', wrongToken.status === 403, String(wrongToken.status))
    const answerBody = new URLSearchParams({ t: String(token), [`q.${questionF.id}.text`]: 'Deep blue' }).toString()
    const posted = await httpCall(`http://127.0.0.1:${phonePort}/answer`, { method: 'POST', body: answerBody })
    const answeredF = await waitFor(async () => {
      const state = await office()
      return state.questions.find((q) => q.id === questionF.id)?.status === 'answered' ? state : null
    }, 10000, 300)
    t.check('D104: an answer posted from the phone answers the question',
      (posted.status === 303 || posted.status === 200) && (answeredF?.questions.find((q) => q.id === questionF.id)?.answer ?? '').includes('Deep blue'),
      `${posted.status} / ${answeredF?.questions.find((q) => q.id === questionF.id)?.answer ?? ''}`)
    snap = await office()
    const remoteOff = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, remoteAnswers: { enabled: false, port: phonePort } })})`)
    t.check('D104: turning the phone page off leaves no links', remoteOff.remote.enabled === false && remoteOff.remote.urls.length === 0,
      JSON.stringify(remoteOff.remote).slice(0, 200))

    // ---------- the New task form starts on the first office repo
    await openNewTask()
    const repoShown = await waitFor(() => ev(`(() => {
      const trigger = document.querySelector('[data-office-task-repo]')
      if (!trigger) return null
      const shown = trigger.innerText.trim()
      return shown.length > 0 ? shown : null
    })()`), 8000, 200)
    t.check('D104: the New task form preselects the first repo', repoShown === officeRepo.name, `${String(repoShown)} vs ${officeRepo.name}`)

    // ---------- project memory: lessons of a closed user task reach the next brief
    snap = await office()
    const lessonsBefore = snap.lessonsCount
    await typeInto('[data-office-task-title]', 'Write the release notes')
    await typeInto('[data-office-task-description]', 'A short summary of this release.')
    await waitFor(() => ev(`(() => { const b = document.querySelector('[data-office-task-send]'); return b && !b.disabled ? true : null })()`), 8000, 200)
    await click(`document.querySelector('[data-office-task-send]')`, 'Send the release notes task')
    const userTask = await waitFor(() => taskByTitle('Write the release notes'), 20000, 400)
    t.check('D104: the form sends a user task', !!userTask && userTask.origin === 'user', userTask?.origin)
    const closedUserTask = await call(byRole.techlead, 'office_set_task_status', {
      task_id: userTask.id,
      status: 'done',
      report: '# Release notes\n\nWritten, read through and checked.',
      lessons: ['Run npm test before done']
    })
    t.check('D104: closing a user task saves its lessons', !isError(closedUserTask), toolText(closedUserTask).slice(0, 250))
    snap = await waitFor(async () => {
      const state = await office()
      return state.lessonsCount > lessonsBefore ? state : null
    }, 10000, 250)
    t.check('D104: the project memory holds the lesson', (snap?.lessonsCount ?? 0) >= 1, String(snap?.lessonsCount))
    // The first send is done only when the form has cleared itself; typing earlier lands in a form that is reset after.
    await waitFor(() => ev(`(() => {
      if (!document.querySelector('[data-office-new-task-dialog][data-state="open"]')) return true
      const title = document.querySelector('[data-office-task-title]')
      return title && !title.disabled && title.value === '' ? true : null
    })()`), 30000, 250)
    await typeInto('[data-office-task-title]', 'Check the lessons reach the brief')
    await typeInto('[data-office-task-description]', 'Any small change; the memory should come along.')
    await waitFor(() => ev(`(() => { const b = document.querySelector('[data-office-task-send]'); return b && !b.disabled ? true : null })()`), 8000, 200)
    await click(`document.querySelector('[data-office-task-send]')`, 'Send the second task')
    // D110: the task goes to the PM first; the PM hands it to the Tech Lead, whose brief carries the lesson.
    const lessonTask = await waitFor(() => taskByTitle('Check the lessons reach the brief'), 20000, 400)
    const handoffLesson = lessonTask === null ? null : await handoffToLead(lessonTask.id, 'Deliver the small change.')
    // The brief reaches the Tech Lead typed into its terminal, or (while its turn is open) in its prompt queue.
    const briefWithLesson = await waitFor(async () => {
      if (await replayHas(leadSession.id, 'Run npm test before done')) return 'terminal'
      const queued = (await ev('window.api.getStore()')).data.sessions.find((s) => s.id === leadSession.id)?.queue ?? []
      return queued.some((item) => item.text.includes('Run npm test before done')) ? 'queue' : null
    }, 70000, 500)
    const secondTask = await taskByTitle('Check the lessons reach the brief')
    const leadTail = briefWithLesson ? '' : norm(await replayOf(leadSession.id)).slice(-600)
    t.check('D104: the next brief tells the Tech Lead the lesson', !!briefWithLesson,
      String(briefWithLesson ?? `not delivered; handoff: ${toolText(handoffLesson).slice(0, 160)}; task ${secondTask ? secondTask.status + ' ' + JSON.stringify(secondTask.notes) : 'missing'}; lead tail: ${leadTail}`))

    // ======================================================================== D105 (Office v5)
    /** An IPC call that must fail: its message, so the check reads why instead of ending the suite. */
    const refused = async (expression) => ev(`${expression}.then(() => 'resolved', (e) => String((e && e.message) || e))`)

    // ---------- backlog: saved for later, and only the person's Start sends it to the Tech Lead
    const backlogTitle = 'Backlog: trim duplicate CSV rows'
    const backlogMade = await ev(`window.api.officeSubmitTask(${js(backlogTitle)}, 'Drop repeated rows before the export.', ${js(officeRepo.id)}, { backlog: true, priority: 3 })`)
    const backlogTask = backlogMade.tasks.find((x) => x.title === backlogTitle)
    t.check('D105: a backlog task is saved with status backlog and priority 3',
      !!backlogTask && backlogTask.status === 'backlog' && backlogTask.priority === 3,
      JSON.stringify({ status: backlogTask?.status, priority: backlogTask?.priority }))
    await sleep(2500)
    t.check('D105: saving to the backlog types nothing into the Tech Lead',
      !(await replayHas(leadSession.id, backlogTitle)))
    const backlogShown = await waitFor(() => ev(`(() => {
      const column = document.querySelector('[data-office-column="backlog"]')
      const card = document.querySelector('[data-office-column="backlog"] [data-office-task=${js(backlogTask.id)}]')
      return column && card ? column.innerText : null
    })()`), 8000, 200)
    t.check('D105: the board shows a Backlog column with the task',
      !!backlogShown && /Backlog/.test(backlogShown) && backlogShown.includes(backlogTitle), String(backlogShown ?? '').slice(0, 160))
    const assignBacklog = await call(byRole.techlead, 'office_assign', { task_id: backlogTask.id, developer: 'Linus' })
    t.check('D105: office_assign refuses a backlog task',
      isError(assignBacklog) && /backlog/i.test(toolText(assignBacklog)), toolText(assignBacklog).slice(0, 200))
    const prioritySet = await ev(`window.api.officeSetTaskPriority(${js(backlogTask.id)}, 1)`)
    t.check('D105: officeSetTaskPriority works', prioritySet.tasks.find((x) => x.id === backlogTask.id)?.priority === 1)
    const backlogStarted = await ev(`window.api.officeTaskAction(${js(backlogTask.id)}, 'start')`)
    t.check('D105: Start puts a backlog task into planning',
      backlogStarted.tasks.find((x) => x.id === backlogTask.id)?.status === 'planning',
      backlogStarted.tasks.find((x) => x.id === backlogTask.id)?.status)
    // D110: a started backlog task also goes to the PM first; the PM hands it on to the Tech Lead.
    const handoffBacklog = await handoffToLead(backlogTask.id, 'Own and deliver the CSV fix.')
    // Typed into the terminal, or (while its turn is open) in the Tech Lead's prompt queue, like the D104 lesson check.
    const backlogBrief = await waitFor(async () => {
      if (await replayHas(leadSession.id, backlogTitle)) return 'terminal'
      const queued = (await ev('window.api.getStore()')).data.sessions.find((s) => s.id === leadSession.id)?.queue ?? []
      return queued.some((item) => item.text.includes(backlogTitle)) ? 'queue' : null
    }, 70000, 500)
    t.check('D105: the Tech Lead receives the started task brief', !!backlogBrief, isError(handoffBacklog) ? toolText(handoffBacklog) : '')

    // ---------- templates: save one, see it in the form, delete it
    const savedTemplate = await ev(`window.api.officeSaveTemplate(${js(backlogTask.id)})`)
    const template = savedTemplate.templates.find((x) => x.title === backlogTitle)
    t.check('D105: officeSaveTemplate adds the task to snapshot.templates', !!template, JSON.stringify(savedTemplate.templates).slice(0, 200))
    // Saving a template writes its own file (no task change), and the window reads the form's templates from a pushed
    // snapshot; a task update is the push (the card's own Save as template goes through the window's hook).
    await ev(`window.api.officeSetTaskPriority(${js(backlogTask.id)}, 2)`)
    await openNewTask()
    const templateChoice = await waitFor(() => ev(`!!document.querySelector('[data-office-task-template]')`), 8000, 200)
    t.check('D105: the New task form shows a template choice', !!templateChoice)
    await closeDialogs()
    const deletedTemplate = template === undefined ? null : await ev(`window.api.officeDeleteTemplate(${js(template.id)})`)
    t.check('D105: officeDeleteTemplate removes the template',
      !!deletedTemplate && !deletedTemplate.templates.some((x) => x.id === template.id))

    // ---------- review before merge, and a stale test after that merge
    const reviewTitle = 'Task G: review before land'
    await call(byRole.techlead, 'office_create_task', { title: reviewTitle, description: 'A commit the person must review first.', repo_id: officeRepo.id })
    const reviewTask = await waitFor(() => taskByTitle(reviewTitle), 10000, 250)
    const staleTitle = 'Task H: test stale after land'
    await call(byRole.techlead, 'office_create_task', { title: staleTitle, description: 'Its passing test is checked after another merge.', repo_id: officeRepo.id })
    const staleTask = await waitFor(() => taskByTitle(staleTitle), 10000, 250)
    t.check('D105: the review and stale-test tasks exist', !!reviewTask && !!staleTask)
    const assignReview = await call(byRole.techlead, 'office_assign', { task_id: reviewTask.id, developer: 'Linus' })
    const staleReport = await call(byRole.tester, 'office_test_report', { task_id: staleTask.id, verdict: 'pass', summary: 'npm test: 42 passing on the open task.', commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }] })
    t.check('D105: the review task is assigned and the other open task has a passing test',
      !isError(assignReview) && !isError(staleReport), JSON.stringify({ assignReview, staleReport }).slice(0, 300))
    fs.writeFileSync(path.join(workTree.path, 'REVIEWED.md'), 'the reviewed change\n')
    git(workTree.path, 'add', 'REVIEWED.md')
    git(workTree.path, 'commit', '-q', '-m', 'Add the reviewed change')
    const toReview = await call(byRole.techlead, 'office_set_task_status', { task_id: reviewTask.id, status: 'review' })
    t.check('D105: the review task goes to review', !isError(toReview), toolText(toReview).slice(0, 200))
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflow: { ...snap.settings.workflow, reviewBeforeLand: true } })})`)
    t.check('D105: the review-before-merge switch can be turned on', snap.settings.workflow.reviewBeforeLand === true)
    const landBeforeReview = await refused(`window.api.officeTaskAction(${js(reviewTask.id)}, 'land')`)
    t.check('D105: Land is refused until the changes are marked reviewed',
      /reviewed/i.test(landBeforeReview), landBeforeReview.slice(0, 200))
    const markedReviewed = await ev(`window.api.officeTaskAction(${js(reviewTask.id)}, 'mark-reviewed')`)
    t.check('D105: mark-reviewed records the review',
      markedReviewed.tasks.find((x) => x.id === reviewTask.id)?.reviewed !== undefined)
    const landedReview = await ev(`window.api.officeTaskAction(${js(reviewTask.id)}, 'land')`)
    t.check('D105: Land succeeds after the review',
      landedReview.tasks.find((x) => x.id === reviewTask.id)?.landed !== undefined,
      landedReview.tasks.find((x) => x.id === reviewTask.id)?.landed?.message)
    const staleAfterLand = await waitFor(async () => {
      const state = await office()
      return state.tasks.find((x) => x.id === staleTask.id)?.testStale === true ? state : null
    }, 10000, 250)
    t.check('D105: the other open task of the repo has its passing test marked stale', !!staleAfterLand)
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflow: { ...snap.settings.workflow, reviewBeforeLand: false } })})`)
    t.check('D105: the review-before-merge switch can be turned off again', snap.settings.workflow.reviewBeforeLand === false)

    // ---------- budget: the cap is shown; a cost (when the fake claude reports one) pauses the task
    snap = await office()
    const budgetOn = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, budget: { perTaskUsd: 0.01, perDayUsd: 0 } })})`)
    t.check('D105: the budget settings save (perTaskUsd 0.01, perDayUsd 0)',
      budgetOn.settings.budget.perTaskUsd === 0.01 && budgetOn.settings.budget.perDayUsd === 0)
    const costTask = budgetOn.tasks.find((x) => x.costUsd !== undefined)
    if (costTask === undefined) {
      const capped = budgetOn.tasks.find((x) => x.parentId === undefined && x.budgetCapUsd === 0.01)
      t.check('D105: no task has a cost, so a root task shows budgetCapUsd 0.01',
        !!capped, JSON.stringify(budgetOn.tasks.filter((x) => x.parentId === undefined).map((x) => [x.title, x.budgetCapUsd])).slice(0, 300))
    } else {
      const pausedForBudget = await waitFor(async () => {
        const state = await office()
        return state.tasks.find((x) => x.paused?.reason === 'budget') ?? null
      }, 45000, 1000)
      t.check('D105: a task over its budget is paused for budget', !!pausedForBudget, pausedForBudget?.title)
      if (pausedForBudget) {
        const continuedBudget = await ev(`window.api.officeTaskAction(${js(pausedForBudget.id)}, 'continue')`)
        const afterContinue = continuedBudget.tasks.find((x) => x.id === pausedForBudget.id)
        t.check('D105: Continue clears the budget pause and raises the cap',
          afterContinue?.paused === undefined && (afterContinue?.budgetUsd ?? 0) > 0.01,
          JSON.stringify({ paused: afterContinue?.paused, budgetUsd: afterContinue?.budgetUsd }))
      }
    }
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, budget: { perTaskUsd: 0, perDayUsd: 0 } })})`)
    t.check('D105: the budget is reset to off', snap.settings.budget.perTaskUsd === 0 && snap.settings.budget.perDayUsd === 0)

    // ---------- Continue is only for a paused task
    const continueNotPaused = await refused(`window.api.officeTaskAction(${js(backlogTask.id)}, 'continue')`)
    t.check('D105: Continue on a task that is not paused is refused',
      /not paused/i.test(continueNotPaused), continueNotPaused.slice(0, 200))

    // ---------- GitHub issues become backlog tasks, without duplicates
    const imported = await ev(`window.api.officeImportIssues(${js(officeRepo.id)})`)
    const issueTasks = imported.tasks.filter((x) => x.repoId === officeRepo.id && x.issue !== undefined)
    const issueNumbers = issueTasks.map((x) => x.issue.number).sort((a, b) => a - b)
    t.check('D105: importing issues makes 2 backlog tasks with #7 and #9',
      issueTasks.length === 2 && issueNumbers.join(',') === '7,9', issueNumbers.join(','))
    t.check('D105: the imported tasks are in the backlog', issueTasks.every((x) => x.status === 'backlog'))
    const importedAgain = await ev(`window.api.officeImportIssues(${js(officeRepo.id)})`)
    const issueTasksAgain = importedAgain.tasks.filter((x) => x.repoId === officeRepo.id && x.issue !== undefined)
    t.check('D105: a second import creates no duplicates', issueTasksAgain.length === 2, String(issueTasksAgain.length))
    const issue7 = issueTasksAgain.find((x) => x.issue.number === 7)
    const issueCard = await waitFor(() => ev(`(() => {
      const card = document.querySelector('[data-office-task=${js(issue7?.id)}]')
      return card && card.innerText.includes('#7') ? card.innerText : null
    })()`), 8000, 200)
    t.check('D105: the imported card shows #7', !!issueCard)

    // ---------- release notes from the reports of tasks closed earlier in this run
    const releaseNotes = await ev(`window.api.officeReleaseNotes(30)`)
    t.check('D105: release notes include a task closed with a report earlier in the run',
      typeof releaseNotes.markdown === 'string' && releaseNotes.markdown.includes('Add dark mode'), String(releaseNotes.markdown).slice(0, 200))
    t.check('D105: the release notes file exists',
      typeof releaseNotes.path === 'string' && fs.existsSync(releaseNotes.path), String(releaseNotes.path))

    // ---------- a fresh adviser: a new session, the old one gone
    const baBefore = (await office()).advisors.find((x) => x.role === 'ba')?.session?.sessionId
    const freshBa = await ev(`window.api.officeFreshAdvisor('ba')`)
    const baAfter = freshBa.advisors.find((x) => x.role === 'ba')?.session?.sessionId
    t.check('D105: a fresh adviser gets a NEW session id',
      !!baBefore && !!baAfter && baBefore !== baAfter, `${String(baBefore)} -> ${String(baAfter)}`)
    const baOldGone = baBefore !== undefined && !(await ev('window.api.getStore()')).data.sessions.some((x) => x.id === baBefore)
    t.check('D105: the old adviser session is gone from the store', baOldGone)

    // ---------- cleanup: D110 sleeps finished task sessions (automatic cleanup removes nothing), then manual cleanup
    const tempName = 'Temp Cleanup'
    // A worktree developer whose only task is cancelled: D110 parks (sleeps) it and keeps the card.
    const tempCreated = await ev(`window.api.officeCreateDeveloper(${js(tempName)}, null, ${js(officeRepo.id)})`)
    const tempDev = tempCreated.developers.find((x) => x.name === tempName)
    await call(byRole.techlead, 'office_create_task', { title: 'Temp: cancelled work', description: 'Created only to check cleanup.' })
    const tempTask = await waitFor(() => taskByTitle('Temp: cancelled work'), 10000, 250)
    if (tempDev !== undefined) {
      await waitRunning(tempDev.sessionId)
      await waitReady(tempDev.sessionId)
    }
    const tempAssigned = tempDev === undefined ? null : await call(byRole.techlead, 'office_assign', { task_id: tempTask.id, developer: tempName })
    t.check('D105: the temp developer has its task', !!tempAssigned && !isError(tempAssigned), toolText(tempAssigned).slice(0, 200))
    await ev(`window.api.officeTaskAction(${js(tempTask.id)}, 'cancel')`)
    // D110: automatic cleanup removes nothing, so the card stays. It is parked: asleep (the task change sleeps it)
    // or, because cancelling tells the developer to stop, awake but not working. Never closed or gone by itself.
    const tempKept = tempDev === undefined ? null : await waitFor(async () => {
      const dev = (await office()).developers.find((x) => x.sessionId === tempDev.sessionId)
      return dev && ['sleeping', 'idle', 'stopped', 'closed'].includes(dev.state) ? dev : null
    }, 15000, 300)
    t.check('D110: with automatic cleanup on (the default) the finished developer is still there, not removed', !!tempKept,
      JSON.stringify(tempKept ?? (await office()).developers.find((x) => x.sessionId === tempDev?.sessionId)))
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, cleanupDevelopers: false })})`)
    t.check('D105: the automatic cleanup switch can be turned off', snap.settings.cleanupDevelopers === false)
    const soloName = 'Solo Cleanup'
    const soloCreated = await ev(`window.api.officeCreateDeveloper(${js(soloName)}, null, null)`)
    const soloDev = soloCreated.developers.find((x) => x.name === soloName)
    await call(byRole.techlead, 'office_create_task', { title: 'Solo: cancelled work', description: 'Becomes cleanable once cancelled.' })
    const soloTask = await waitFor(() => taskByTitle('Solo: cancelled work'), 10000, 250)
    if (soloDev !== undefined) {
      await waitRunning(soloDev.sessionId)
      await waitReady(soloDev.sessionId)
    }
    const soloAssigned = soloDev === undefined ? null : await call(byRole.techlead, 'office_assign', { task_id: soloTask.id, developer: soloName })
    t.check('D105: the new developer has its task', !!soloAssigned && !isError(soloAssigned), toolText(soloAssigned).slice(0, 200))
    await ev(`window.api.officeTaskAction(${js(soloTask.id)}, 'cancel')`)
    const soloCleanable = soloDev === undefined ? null : await waitFor(async () => (await office()).developers.find((x) => x.sessionId === soloDev.sessionId && x.cleanable === true) ?? null, 15000, 300)
    t.check('D105: with cleanup off, a developer with only cancelled work is cleanable', !!soloCleanable)
    const cleanedSolo = soloDev === undefined ? null : await ev(`window.api.officeCleanupDeveloper(${js(soloDev.sessionId)})`)
    const leftoverSolo = cleanedSolo?.developers.find((x) => x.sessionId === soloDev?.sessionId)
    t.check('D105: officeCleanupDeveloper removes it from snapshot.developers',
      !!cleanedSolo && leftoverSolo === undefined,
      leftoverSolo === undefined ? '' : `still listed: ${JSON.stringify(leftoverSolo)}`)
    const refusedCleanup = await refused(`window.api.officeCleanupDeveloper(${js(workDev.id)})`)
    t.check('D105: a developer with an active task is refused with "still has work"',
      /still has work/i.test(refusedCleanup), refusedCleanup.slice(0, 240))

    // ---------- safe files: the task file is whole JSON and no temp file is left behind
    const officeDir = path.join(app.userData, 'office')
    let tasksJsonValid = false
    try {
      JSON.parse(fs.readFileSync(path.join(officeDir, 'tasks.json'), 'utf8'))
      tasksJsonValid = true
    } catch { /* the check fails with the evidence below */ }
    t.check('D105: office/tasks.json is valid JSON after all of the above', tasksJsonValid)
    const taskTemps = fs.readdirSync(officeDir).filter((f) => f.startsWith('tasks.json.tmp-'))
    t.check('D105: no tasks.json temp file is left in office/', taskTemps.length === 0, taskTemps.join(','))

    // ======================================================================== D106 (Office v6)
    // ---------- the workflow prompt is a template the person edits; the Tech Lead reads it filled in
    const flowTitle = 'D106 custom flow task'
    const customFlow = 'CUSTOM FLOW: {{TASK_TITLE}}\n\n{{STEPS}}'
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflowPrompt: customFlow })})`)
    t.check('D106: the workflow prompt saves as a custom template', snap.settings.workflowPrompt === customFlow)
    const flowMade = await ev(`window.api.officeSubmitTask(${js(flowTitle)}, 'A task that must arrive in the custom flow.', ${js(officeRepo.id)}).then(() => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    t.check('D106: a task can be sent while a custom workflow prompt is saved', flowMade.ok === true, JSON.stringify(flowMade))
    // D110: the task goes to the PM; only the PM's handoff gives the Tech Lead the custom workflow brief.
    const customFlowTask = await waitFor(() => taskByTitle(flowTitle), 20000, 400)
    const handoffFlow = customFlowTask === null ? null : await handoffToLead(customFlowTask.id, 'Follow the custom flow and deliver the change.')
    // The custom prompt replaces the built-in brief, so the phrase and the filled title are in what was typed into the
    // Tech Lead's terminal (the whole brief, not just the task line).
    const customTail = await waitFor(async () => {
      const text = norm(await replayOf(leadSession.id))
      const at = text.lastIndexOf('CUSTOM FLOW')
      if (at >= 0) return text.slice(at)
      const queued = (await ev('window.api.getStore()')).data.sessions.find((s) => s.id === leadSession.id)?.queue ?? []
      const item = queued.find((q) => q.text.includes('CUSTOM FLOW'))
      return item ? norm(item.text) : null
    }, 70000, 500)
    t.check('D106: the Tech Lead receives the custom workflow prompt', !!customTail, isError(handoffFlow) ? toolText(handoffFlow) : '')
    t.check('D106: ...with the task title filled in for {{TASK_TITLE}}', !!customTail && customTail.includes(flowTitle))
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, workflowPrompt: '' })})`)
    t.check('D106: an empty workflow prompt is the built-in one again', snap.settings.workflowPrompt === '')
    // officeSetSettings over window.api does not push a snapshot (the Setup Save path updates the window from the
    // returned snapshot instead), so one task change pushes the reset settings to the screen before Setup is opened.
    const flowPromptTask = (await office()).tasks.find((x) => x.title === flowTitle)
    if (flowPromptTask !== undefined) await ev(`window.api.officeSetTaskPriority(${js(flowPromptTask.id)}, 1)`)

    // ---------- the Setup tab has the workflow prompt editor, showing the built-in text while the prompt is empty
    await openSetup()
    const flowEditor = await waitFor(() => ev(`(() => {
      const area = document.querySelector('[data-office-workflow-prompt]')
      return area && area.value.includes('You own this task and the team') ? area.value : null
    })()`), 8000, 200)
    const editorDetail = flowEditor !== null ? '' : JSON.stringify(await ev(`(() => {
      const areas = [...document.querySelectorAll('[data-office-workflow-prompt]')]
      const panel = document.querySelector('[data-office-setup-dialog]')
      return {
        areas: areas.length,
        value: areas.length > 0 ? String(areas[0].value).slice(0, 200) : null,
        setupVisible: panel ? !panel.classList.contains('hidden') : null,
        source: document.querySelector('[data-office-workflow-prompt-source]')?.getAttribute('data-office-workflow-prompt-source') ?? null
      }
    })()`))
    t.check('D106: the Setup tab has the workflow prompt editor with the built-in text', !!flowEditor, editorDetail)
    await closeDialogs()

    // ---------- Export / Import: the OS dialogs cannot be answered from the e2e (officeWiring takes deps.dialogs and has
    // no env hook), so the built app is only checked for the two window.api calls; the dialog + file path is unit-tested
    // (officeWiring.test.ts, officeConfigTransfer.test.ts). The pure round trip is covered there, not here.
    const configApi = await ev(`({ exportConfig: typeof window.api.officeExportConfig, readConfigFile: typeof window.api.officeReadConfigFile })`)
    t.check('D106: officeExportConfig and officeReadConfigFile exist on window.api (the dialog path is unit-tested only)',
      configApi.exportConfig === 'function' && configApi.readConfigFile === 'function', JSON.stringify(configApi))

    // ---------- a task across two repos: one developer per repo, chosen with repo_id
    const repoBDir = makeRepo(root, 'second-app')
    const repoBAdded = await ev(`window.api.officeAddRepo(${js(repoBDir)}).then((s) => ({ ok: true, repos: s.repos }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const officeRepoB = repoBAdded.repos?.find((r) => r.name === 'second-app')
    t.check('D106: a second office repository can be added', !!officeRepoB,
      JSON.stringify({ ok: repoBAdded.ok, repos: (repoBAdded.repos ?? []).map((r) => r.name), message: repoBAdded.message }))
    const multiTitle = 'D106 task across two repos'
    const multiMade = await ev(`window.api.officeSubmitTask(${js(multiTitle)}, 'One change in both repositories.', ${js(officeRepo.id)}, { repoIds: [${js(officeRepo.id)}, ${js(officeRepoB?.id ?? 'missing')}] }).then((s) => ({ ok: true, tasks: s.tasks }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const multiTask = multiMade.tasks?.find((x) => x.title === multiTitle)
    t.check('D106: the task stores both repositories in repoIds, in the person\'s order',
      multiMade.ok === true && JSON.stringify(multiTask?.repoIds ?? null) === JSON.stringify([officeRepo.id, officeRepoB?.id]),
      JSON.stringify({ ok: multiMade.ok, message: multiMade.message, repoId: multiTask?.repoId, repoIds: multiTask?.repoIds }))
    const multiTaskId = multiTask?.id ?? 'missing'
    // D110: the PM hands this task to the Tech Lead; the Tech Lead brief is the one that lists both repos.
    const handoffMulti = multiTask === undefined ? null : await handoffToLead(multiTask.id, 'Deliver the change in both repositories.')
    // Read only the brief of THIS task: the first repo's name is in earlier briefs too.
    const multiBrief = await waitFor(async () => {
      const text = norm(await replayOf(leadSession.id))
      const at = text.lastIndexOf(norm(multiTitle))
      if (at >= 0) {
        const tail = text.slice(at)
        if (tail.includes(officeRepo.name) && tail.includes(officeRepoB.name)) return tail
      }
      const queued = (await ev('window.api.getStore()')).data.sessions.find((s) => s.id === leadSession.id)?.queue ?? []
      const item = queued.find((q) => q.text.includes(multiTitle) && q.text.includes(officeRepo.name) && q.text.includes(officeRepoB.name))
      return item ? item.text : null
    }, 70000, 500)
    t.check('D106: the Tech Lead\'s brief lists both repository names', !!multiBrief, isError(handoffMulti) ? toolText(handoffMulti) : '')
    const devWithoutRepo = await call(byRole.techlead, 'office_create_developer', { name: 'MultiDev', task_id: multiTaskId })
    t.check('D106: office_create_developer without repo_id is refused for a task across several repositories',
      isError(devWithoutRepo) && /several repositories/i.test(toolText(devWithoutRepo)), toolText(devWithoutRepo).slice(0, 240))
    const devWithRepo = await call(byRole.techlead, 'office_create_developer', {
      name: 'MultiDev', task_id: multiTaskId, repo_id: officeRepoB?.id ?? 'missing'
    })
    t.check('D106: ...and accepted with repo_id of one of them', !isError(devWithRepo), toolText(devWithRepo).slice(0, 240))
    const multiDev = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'developer' && s.name === 'MultiDev') ?? null, 15000, 300)
    // Let this Claude session's process start (its fake args file) before the OpenCode check counts Claude launches.
    if (multiDev !== null) await waitRunning(multiDev.id)
    await sleep(1000)
    await openNewTask()
    const repoChips = await waitFor(() => ev(`(() => {
      const chips = [...document.querySelectorAll('[data-office-task-repo-option]')].map((n) => n.getAttribute('data-office-task-repo-option'))
      return chips.length > 0 ? chips : null
    })()`), 8000, 200)
    t.check('D106: the New task form shows one chip per office repo',
      !!repoChips && repoChips.includes(officeRepo.id) && !!officeRepoB && repoChips.includes(officeRepoB.id) && repoChips.length === (repoBAdded.repos?.length ?? -1),
      JSON.stringify(repoChips))
    await closeDialogs()

    // ---------- an OpenCode developer: the session and the snapshot say opencode; no Claude process starts for it
    const argsBeforeOlive = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-')).length
    const oliveMade = await ev(`window.api.officeCreateDeveloper('Olive', null, ${js(officeRepo.id)}, 'opencode').then((s) => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const olive = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'developer' && s.name === 'Olive') ?? null, 15000, 300)
    t.check('D106: officeCreateDeveloper with opencode stores an OpenCode developer session',
      !!olive && olive.agent === 'opencode', JSON.stringify({ agent: olive?.agent, made: oliveMade }))
    snap = await office()
    t.check('D106: the snapshot developer view says agent opencode',
      snap.developers.find((d) => d.sessionId === olive?.id)?.agent === 'opencode',
      JSON.stringify(snap.developers.find((d) => d.sessionId === olive?.id)))
    // OpenCode may not be installed in the fake environment, but it must never have been launched as a Claude session.
    await sleep(4000)
    const argsAfterOlive = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-')).length
    t.check('D106: no Claude process was launched for the OpenCode developer', argsAfterOlive === argsBeforeOlive,
      `${argsBeforeOlive} -> ${argsAfterOlive}`)
    if (olive !== null) await ev(`window.api.removeSession(${js(olive.id)})`)

    // ---------- the Developer settings' default agent: the Tech Lead's new developer uses it, then it is Claude again
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, developer: { ...snap.settings.developer, agent: 'opencode' } })})`)
    t.check('D106: the Developer settings can default to OpenCode', snap.settings.developer.agent === 'opencode')
    const defaultAgentMade = await call(byRole.techlead, 'office_create_developer', { name: 'DefaultOc' })
    const defaultAgentDev = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'developer' && s.name === 'DefaultOc') ?? null, 15000, 300)
    t.check('D106: the Tech Lead\'s new developer runs on the default agent (opencode)',
      !isError(defaultAgentMade) && defaultAgentDev?.agent === 'opencode',
      JSON.stringify({ agent: defaultAgentDev?.agent, answer: toolText(defaultAgentMade).slice(0, 200) }))
    snap = await office()
    snap = await ev(`window.api.officeSetSettings(${js({ ...snap.settings, developer: { ...snap.settings.developer, agent: 'claude' } })})`)
    t.check('D106: the Developer settings default agent is back to Claude', snap.settings.developer.agent === 'claude')
    if (defaultAgentDev !== null) await ev(`window.api.removeSession(${js(defaultAgentDev.id)})`)

    // ======================================================================== D107 (Office v7: Cursor developers)
    // A Cursor developer takes its Office tools and its role prompt from its own folder: `.cursor/mcp.json` and
    // `.cursor/rules/sessiondeck-office.mdc`, both hidden from git by the repo's local exclude. The fake cursor-agent
    // (first on PATH, see writeFakeCursor) also lets this run read the exact launch line.

    // ---------- creating a Cursor developer
    const coraMade = await ev(`window.api.officeCreateDeveloper('Cora', null, ${js(officeRepo.id)}, 'cursor').then(() => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const cora = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'developer' && s.name === 'Cora') ?? null, 15000, 300)
    t.check('D107: officeCreateDeveloper with cursor stores a Cursor developer session',
      !!cora && cora.agent === 'cursor' && cora.officeRole === 'developer',
      JSON.stringify({ agent: cora?.agent, role: cora?.officeRole, created: coraMade }))
    snap = await office()
    const coraView = snap.developers.find((d) => d.sessionId === cora?.id)
    t.check('D107: the snapshot developer view says agent cursor', coraView?.agent === 'cursor', JSON.stringify(coraView))

    // ---------- the files in its folder (up to 15 s for the session to start)
    const coraStarted = await waitFor(() => (cursorLaunches(cursorLog).length > 0 ? true : null), 15000, 250)
    const coraFolder = typeof cora?.cwd === 'string' ? cora.cwd : ''
    const coraFiles = coraFolder === '' ? null : await waitFor(() => {
      try {
        return {
          mcp: JSON.parse(fs.readFileSync(path.join(coraFolder, '.cursor', 'mcp.json'), 'utf8')),
          rule: fs.readFileSync(path.join(coraFolder, '.cursor', 'rules', 'sessiondeck-office.mdc'), 'utf8')
        }
      } catch {
        return null
      }
    }, 15000, 250)
    const coraServer = coraFiles?.mcp?.mcpServers?.['sessiondeck-office']
    t.check('D107: .cursor/mcp.json holds sessiondeck-office with x-office-role developer and this session id',
      !!coraServer && coraServer.headers?.['x-office-role'] === 'developer' && coraServer.headers?.['x-office-session'] === cora?.id,
      JSON.stringify(coraServer ?? { folder: coraFolder, started: coraStarted }).slice(0, 260))
    t.check('D107: .cursor/rules/sessiondeck-office.mdc starts with the alwaysApply front matter and has the Developer prompt',
      typeof coraFiles?.rule === 'string' && coraFiles.rule.startsWith('---\nalwaysApply: true\n---') && /Developer/.test(coraFiles.rule),
      String(coraFiles?.rule ?? `folder ${coraFolder || '(none)'}, started ${coraStarted}`).slice(0, 200))

    // ---------- git hygiene: the two files never show up as changes, and the repo's local exclude lists them
    const coraGit = (...args) => {
      try {
        return { out: git(coraFolder, ...args) }
      } catch (e) {
        return { out: '', error: String((e && e.message) || e) }
      }
    }
    const coraStatus = coraGit('status', '--porcelain')
    t.check('D107: git status does not list .cursor/ (the exclude file hides it)',
      !/\.cursor[\\/]/.test(coraStatus.out), (coraStatus.out || coraStatus.error || '(clean)').slice(0, 220))
    const coraCommon = coraGit('rev-parse', '--git-common-dir')
    const coraExclude = coraCommon.out === '' ? '' : path.join(path.resolve(coraFolder || '.', coraCommon.out), 'info', 'exclude')
    let coraExcludeText = ''
    if (coraExclude !== '') {
      try {
        coraExcludeText = fs.readFileSync(coraExclude, 'utf8')
      } catch { /* the check reports the path */ }
    }
    const coraExcludeLines = coraExcludeText.split(/\r?\n/).map((line) => line.trim())
    t.check('D107: the repo\'s info/exclude lists both Cursor files',
      coraExcludeLines.includes('.cursor/mcp.json') && coraExcludeLines.includes('.cursor/rules/sessiondeck-office.mdc'),
      `${coraExclude || coraCommon.error || '(no git common dir)'}: ${coraExcludeLines.filter(Boolean).join(' | ')}`.slice(0, 300))

    // ---------- the launch: this script sees it (the fake cursor-agent logs its argv), so it is checked, not skipped
    const coraLaunches = cursorLaunches(cursorLog)
    const coraLaunch = (coraLaunches.find((l) => String(l.cwd).toLowerCase() === coraFolder.toLowerCase()) ?? coraLaunches[0])?.argv ?? null
    t.check('D107: the Cursor launch included --approve-mcps',
      Array.isArray(coraLaunch) && coraLaunch.includes('--approve-mcps'), JSON.stringify(coraLaunch ?? coraLaunches))

    // ---------- cleanup: the developer this section made, so the later checks are not disturbed
    if (cora !== null) await ev(`window.api.removeSession(${js(cora.id)})`)
    const coraGone = await waitFor(async () => {
      const sessions = (await ev('window.api.getStore()')).data.sessions
      return (cora === null || sessions.every((s) => s.id !== cora.id)) ? true : null
    }, 8000, 250)
    t.check('D107: the Cursor developer is removed again', coraGone === true)

    // ======================================================================== D108 (Office v8: advisers choose their agent)
    // An adviser's template now names its agent (Claude by default). Changing it and starting the team removes the old
    // session and starts one on the new agent; a Cursor adviser starts in its own folder under the Office workspace, so
    // its .cursor files are its own. The fake cursor-agent (first on PATH) records the launch line, as in D107.

    // ---------- the BA template asks for Cursor
    const setBaAgent = (agent) => ev(`(async () => {
      const settings = (await window.api.officeState()).settings
      return window.api.officeSetSettings({ ...settings, templates: { ...settings.templates, ba: { ...(settings.templates.ba ?? {}), agent: ${js(agent)} } } })
    })()`)
    const baBeforeD108 = (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'ba' && s.closedAt === undefined)
    let d108Snap = await setBaAgent('cursor')
    const baCursorAdvisor = d108Snap.advisors.find((a) => a.role === 'ba')
    t.check('D108: the BA template can choose Cursor (snapshot advisor agent)', baCursorAdvisor?.agent === 'cursor', JSON.stringify(baCursorAdvisor))

    // ---------- Start team moves the BA to a new Cursor session in its own folder
    await ev('window.api.officeStartAdvisors()')
    const baCursor = await waitFor(async () => {
      const now = (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'ba' && s.closedAt === undefined)
      return now && now.agent === 'cursor' ? now : null
    }, 30000, 300)
    t.check('D108: Start team starts the BA on Cursor', !!baCursor && baCursor.agent === 'cursor' && baCursor.id !== baBeforeD108?.id,
      JSON.stringify({ before: baBeforeD108?.id, now: baCursor?.id, agent: baCursor?.agent }))
    const baSessions = (await ev('window.api.getStore()')).data.sessions.filter((s) => s.officeRole === 'ba')
    t.check('D108: the old Claude BA session is gone from the store',
      baBeforeD108 === undefined || baSessions.every((s) => s.id !== baBeforeD108.id),
      baSessions.map((s) => `${s.id}:${s.agent ?? 'claude'}:${s.closedAt === undefined ? 'open' : 'closed'}`).join(', ') || '(none)')
    const baFolder = typeof baCursor?.cwd === 'string' ? path.normalize(baCursor.cwd) : ''
    const baWorkspace = path.join(app.userData, 'office', 'workspace', 'ba')
    // macOS: /var is /private/var, so compare real paths.
    const realOr = (p) => { try { return fs.realpathSync(p) } catch { return path.normalize(p) } }
    t.check('D108: the Cursor BA runs in the BA hub folder under the Office workspace',
      baFolder !== '' && realOr(baFolder).toLowerCase() === realOr(baWorkspace).toLowerCase(), `${baFolder || '(none)'} (expected ${baWorkspace})`)
    const baFiles = baFolder === '' ? null : await waitFor(() => {
      try {
        return {
          mcp: JSON.parse(fs.readFileSync(path.join(baFolder, '.cursor', 'mcp.json'), 'utf8')),
          rule: fs.readFileSync(path.join(baFolder, '.cursor', 'rules', 'sessiondeck-office.mdc'), 'utf8')
        }
      } catch {
        return null
      }
    }, 15000, 250)
    const baServer = baFiles?.mcp?.mcpServers?.['sessiondeck-office']
    t.check('D108: .cursor/mcp.json in that folder has x-office-role ba and this session id',
      baServer?.headers?.['x-office-role'] === 'ba' && baServer?.headers?.['x-office-session'] === baCursor?.id,
      JSON.stringify(baServer ?? { folder: baFolder }).slice(0, 260))
    t.check('D108: .cursor/rules/sessiondeck-office.mdc has the alwaysApply front matter and the Business Analyst prompt',
      typeof baFiles?.rule === 'string' && baFiles.rule.startsWith('---\nalwaysApply: true\n---') && /Business Analyst/.test(baFiles.rule),
      String(baFiles?.rule ?? `folder ${baFolder || '(none)'}`).slice(0, 180))
    const baLaunch = await waitFor(() => {
      if (baFolder === '') return null
      return cursorLaunches(cursorLog).find((l) => String(l.cwd).toLowerCase() === baFolder.toLowerCase()) ?? null
    }, 15000, 250)
    t.check('D108: the Cursor BA launch included --approve-mcps',
      Array.isArray(baLaunch?.argv) && baLaunch.argv.includes('--approve-mcps'), JSON.stringify(baLaunch?.argv ?? []).slice(0, 300))
    // D108: an adviser reads the office repos through --add-dir (the office has my-app and second-app by now).
    const d108RepoPaths = (await office()).repos.map((r) => r.path)
    const baArgvLower = (baLaunch?.argv ?? []).map((arg) => String(arg).toLowerCase())
    t.check('D108: ...and --add-dir for every office repo path',
      d108RepoPaths.length > 0 && Array.isArray(baLaunch?.argv) && baLaunch.argv.includes('--add-dir') &&
        d108RepoPaths.every((repoPath) => baArgvLower.includes(String(repoPath).toLowerCase())),
      JSON.stringify({ repos: d108RepoPaths, argv: baLaunch?.argv ?? [] }).slice(0, 400))

    // ---------- the Tech Lead can still ask the BA on its new agent
    // The fake Cursor never answers, so a timeout or an empty answer is accepted; being refused for an unknown role or
    // for a missing session is a real failure. The client gives up after 30 s (the app waits 300 s for an answer).
    const d108Ask = await (async () => {
      try {
        const response = await fetch(byRole.techlead.mcpServers.office.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...byRole.techlead.mcpServers.office.headers },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'office_ask', arguments: { role: 'ba', question: 'D108: confirm the office reaches the BA on its new agent.' } }
          }),
          signal: AbortSignal.timeout(30000)
        })
        const text = await response.text()
        return text.length > 0 ? JSON.parse(text) : null
      } catch (error) {
        return { clientStopped: String((error && error.message) || error) }
      }
    })()
    const d108AskText = d108Ask === null ? '' : JSON.stringify(d108Ask)
    t.check('D108: office_ask from the Tech Lead reaches the BA (a timeout or empty answer is accepted)',
      !/no session|unknown role|unknown tool/i.test(d108AskText), d108AskText.slice(0, 320))

    // ---------- back to Claude: the Cursor session is replaced by a Claude one
    const baCursorId = baCursor?.id
    await setBaAgent('claude')
    await ev('window.api.officeStartAdvisors()')
    const baClaude = await waitFor(async () => {
      const now = (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'ba' && s.closedAt === undefined)
      return now && (now.agent === undefined || now.agent === 'claude') && now.id !== baCursorId ? now : null
    }, 30000, 300)
    t.check('D108: setting the BA back to Claude starts a Claude BA again',
      !!baClaude && (baClaude.agent === undefined || baClaude.agent === 'claude'),
      JSON.stringify({ id: baClaude?.id, agent: baClaude?.agent, cwd: baClaude?.cwd }))
    const baCursorGone = await waitFor(async () => {
      const sessions = (await ev('window.api.getStore()')).data.sessions
      return baCursorId === undefined || sessions.every((s) => s.id !== baCursorId) ? true : null
    }, 8000, 250)
    t.check('D108: the Cursor BA session is gone after the switch back', baCursorGone === true)

    // ---------- Export carries the choice: the settings the exporter reads hold the template agent
    // The dialog path and the round trip are unit-tested (officeConfigTransfer.test.ts); here the snapshot is checked.
    d108Snap = await setBaAgent('opencode')
    t.check('D108: snapshot.settings.templates.ba.agent is opencode', d108Snap.settings.templates?.ba?.agent === 'opencode',
      JSON.stringify(d108Snap.settings.templates?.ba))
    d108Snap = await setBaAgent('claude')
    t.check('D108: the BA template is back to Claude', d108Snap.settings.templates?.ba?.agent === 'claude',
      JSON.stringify(d108Snap.settings.templates?.ba))

    // ======================================================================== D119 (Office v11)
    // The flow fixes of D119 against the built app: a long brief becomes a file, a hold stops a handoff, one cancel
    // path, a test-only submit skips the PM, the Jira go closes the task, the Tester works in the developer's folder,
    // office_get_task for every role, office_assign_developer, needsMerge and the adviser turn counts.
    const taskNow = async (id) => (await office()).tasks.find((x) => x.id === id)
    /** The MCP config whose Office header names this session (null until its launch file is written). */
    const configForSession = (sessionId) =>
      reloadOfficeConfigs().find((config) => config.mcpServers?.office?.headers?.['x-office-session'] === sessionId) ?? null
    const briefsDir = path.join(app.userData, 'office', 'briefs')

    // ---------- 1. a long brief is written to a file and the session gets its path
    const longSentence = 'The checkout flow must keep the receipt line and the tax total in the same currency. '
    const longDescription = longSentence.repeat(Math.ceil(6000 / longSentence.length)).slice(0, 6000).trim()
    const longTitle = 'D119 long brief: checkout currency'
    const longSent = await ev(`window.api.officeSubmitTask(${js(longTitle)}, ${js(longDescription)}, ${js(officeRepo.id)}).then((s) => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const longTask = await waitFor(() => taskByTitle(longTitle), 20000, 400)
    t.check('D119: a build task with a ~6000-character brief is stored', longSent.ok === true && !!longTask,
      JSON.stringify({ ok: longSent.ok, message: longSent.message, chars: longTask?.description?.length }).slice(0, 300))
    const longHandoff = longTask === undefined ? null : await handoffToLead(longTask.id, 'Deliver the long brief.')
    const longBrief = longTask === undefined ? null : await waitFor(async () => {
      const replay = await replayOf(leadSession.id)
      if (!squeeze(replay).includes(squeeze('[Office] Your full brief is in this file'))) return null
      const files = fs.existsSync(briefsDir)
        ? fs.readdirSync(briefsDir).filter((name) => name.startsWith(`${longTask.id}-`) && name.endsWith('.md'))
        : []
      for (const name of files) {
        if (!squeeze(replay).includes(squeeze(name))) continue
        const filePath = path.join(briefsDir, name)
        const fileText = fs.readFileSync(filePath, 'utf8')
        if (fileText.includes(longDescription) && fileText.includes(longDescription.slice(-60))) {
          return { filePath, fileText }
        }
      }
      return null
    }, 70000, 500)
    t.check('D119: the Tech Lead replay points at a .md brief file', !!longBrief,
      isError(longHandoff) ? toolText(longHandoff).slice(0, 240) : `task ${longTask?.id ?? '(missing)'}`)
    t.check('D119: the brief file holds the whole description, its end too',
      !!longBrief && longBrief.fileText.length >= 6000 && longBrief.fileText.includes(longDescription.slice(-60)),
      longBrief?.filePath)

    // ---------- 2. a handoff respects a hold
    const holdTitle = 'D119 hold: no handoff'
    await call(byRole.techlead, 'office_create_task', { title: holdTitle, description: 'A task whose open question blocks a handoff.' })
    const holdTask = await waitFor(() => taskByTitle(holdTitle), 10000, 250)
    if (holdTask !== undefined) {
      await call(byRole.techlead, 'office_raise_question', {
        task_id: holdTask.id,
        question: 'D119: which colour is the accent?',
        context: 'Asked the BA; it is the person\'s own call.'
      })
    }
    const holdOn = holdTask === undefined ? null : await waitFor(async () => ((await taskNow(holdTask.id))?.status === 'pending-question' ? true : null), 10000, 250)
    const heldHandoff = holdTask === undefined ? null : await call(byRole.pm, 'office_handoff', {
      task_id: holdTask.id,
      role: 'techlead',
      expected: 'Deliver it after the answer.',
      constraints: ''
    })
    t.check('D119: office_handoff refuses a task on hold ("on hold")',
      !!holdOn && isError(heldHandoff) && /on hold/i.test(toolText(heldHandoff)), toolText(heldHandoff).slice(0, 240))
    const holdReleased = holdTask === undefined ? null : await ev(`window.api.officeTaskAction(${js(holdTask.id)}, 'release')`)
    const holdReleasedView = holdReleased?.tasks.find((x) => x.id === holdTask?.id)
    t.check('D119: release takes the hold off so the run stays clean', holdReleasedView?.status === 'planning', holdReleasedView?.status)

    // ---------- 3. one cancel path (the PM's tool, not the window's own patch)
    const cancelTitle = 'D119 cancel: withdraw the question'
    await call(byRole.techlead, 'office_create_task', { title: cancelTitle, description: 'Cancelled while its question is open.' })
    const cancelTask = await waitFor(() => taskByTitle(cancelTitle), 10000, 250)
    if (cancelTask !== undefined) {
      await call(byRole.techlead, 'office_raise_question', {
        task_id: cancelTask.id,
        question: 'D119: do we still want this?',
        context: 'Asked the team; only the person can decide.'
      })
    }
    if (cancelTask !== undefined) {
      await waitFor(async () => ((await taskNow(cancelTask.id))?.status === 'pending-question' ? true : null), 10000, 250)
    }
    const pmCancel = cancelTask === undefined ? null : await call(byRole.pm, 'office_set_task_status', { task_id: cancelTask.id, status: 'cancelled' })
    const cancelView = cancelTask === undefined ? undefined : await taskNow(cancelTask.id)
    const cancelQuestions = cancelTask === undefined ? [] : (await office()).questions.filter((q) => q.task === cancelTask.id)
    t.check('D119: cancelling as the PM withdraws the question (one cancel path)',
      !isError(pmCancel) && cancelView?.status === 'cancelled' && cancelQuestions.length > 0 && cancelQuestions.every((q) => q.status === 'withdrawn'),
      JSON.stringify({ task: cancelView?.status, questions: cancelQuestions.map((q) => q.status), answer: toolText(pmCancel).slice(0, 160) }))

    // ---------- 4. a test-only submit skips the PM
    const qaTitle = 'D119 test-only: QA-1 smoke'
    const qaSent = await ev(`window.api.officeSubmitTask(${js(qaTitle)}, 'Run the smoke suite on the release branch.', ${js(officeRepo.id)}, { intent: 'test', ticketId: 'QA-1', testRef: 'main' }).then(() => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const qaTask = await waitFor(() => taskByTitle(qaTitle), 20000, 400)
    t.check('D119: a test-only submit stores testRef main and ownerRole tester',
      qaSent.ok === true && qaTask?.testRef === 'main' && qaTask?.ownerRole === 'tester',
      JSON.stringify({ ok: qaSent.ok, message: qaSent.message, testRef: qaTask?.testRef, ownerRole: qaTask?.ownerRole }).slice(0, 300))
    const qaTester = await waitFor(async () => {
      const sessions = (await ev('window.api.getStore()')).data.sessions
      return sessions.find((s) => s.officeRole === 'tester' && String(s.name || '').startsWith('Tester · QA-1 ·')) ?? null
    }, 20000, 300)
    t.check('D119: the ticket Tester session is named "Tester · QA-1 · …"', !!qaTester, qaTester?.name)
    const pmLive = (await ev('window.api.getStore()')).data.sessions.find((s) => s.officeRole === 'pm' && s.closedAt === undefined)
    await sleep(5000)
    const pmGotTestOnlyTitle = pmLive === undefined ? true : await replayHas(pmLive.id, qaTitle)
    // Evidence, not a weaker check: the line the PM terminal shows around the title when it got one.
    const pmReplayText = pmLive === undefined ? '' : norm(await replayOf(pmLive.id))
    const pmTitleAt = pmReplayText.lastIndexOf(qaTitle)
    const pmEvidence = pmTitleAt < 0 ? '' : pmReplayText.slice(Math.max(0, pmTitleAt - 120), pmTitleAt + qaTitle.length + 60)
    t.check('D119: a test-only task skips the PM (no such title in its replay after 5 s)',
      !!pmLive && pmGotTestOnlyTitle === false,
      pmLive === undefined ? '(no PM session)' : pmGotTestOnlyTitle ? `the PM replay contains the title: …${pmEvidence}…` : '')
    const qaCheckout = qaTester === null ? null : await waitFor(async () => ((await replayHas(qaTester.id, 'Check out main')) ? true : null), 60000, 500)
    t.check('D119: the Tester brief says "Check out main"', !!qaCheckout)

    // ---------- 5. the Jira go closes the task
    const qaMcp = qaTester === null ? null : await waitFor(() => configForSession(qaTester.id), 30000, 500)
    t.check('D119: the ticket Tester has an Office MCP config', !!qaMcp)
    // D120: the Jira go question only exists once the person wrote a Jira guide; restored after this check.
    const jiraGuideBefore = (await office()).settings.jiraGuide ?? ''
    await ev(`window.api.officeSetSettings(${js({ ...(await office()).settings, jiraGuide: 'E2E: comment with jira-cli.' })})`)
    const qaReport =qaMcp === null || qaTask === undefined ? null : await call(qaMcp, 'office_test_report', {
      task_id: qaTask.id,
      verdict: 'pass',
      summary: 'D119: the smoke suite passed on main.',
      commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }]
    })
    const jiraHold = qaTask === undefined ? null : await waitFor(async () => {
      const state = await office()
      const view = state.tasks.find((x) => x.id === qaTask.id)
      const confirm = state.questions.find((q) => q.task === qaTask.id && q.status === 'open' && q.kind === 'confirm')
      return view?.status === 'pending-question' && confirm ? confirm : null
    }, 15000, 300)
    t.check('D119: a test-only PASS raises the Jira confirm and holds the task',
      qaReport !== null && !isError(qaReport) && !!jiraHold, toolText(qaReport).slice(0, 240))
    const jiraAnswer = jiraHold === null ? 'no question' : await refused(`window.api.officeAnswerQuestions([{ questionId: ${js(jiraHold.id)}, selected: ['yes'], text: '' }])`)
    const qaDone = qaTask === undefined ? null : await waitFor(async () => ((await taskNow(qaTask.id))?.status === 'done' ? true : null), 15000, 300)
    t.check('D119: answering the Jira confirm closes the task done',
      jiraAnswer === 'resolved' && !!qaDone, `${jiraAnswer} / ${qaTask === undefined ? '(no task)' : (await taskNow(qaTask.id))?.status}`)
    await ev(`window.api.officeSetSettings(${js({ ...(await office()).settings, jiraGuide: jiraGuideBefore })})`)

    // ---------- 8. office_assign_developer creates and assigns in one call (it supplies check 6's developer)
    const subTitle = 'D119 sub-task: Quinn adds the toggle'
    await call(byRole.techlead, 'office_create_task', {
      title: subTitle,
      description: 'A small settings toggle for the Tester to check.',
      parent_id: longTask?.id ?? 'missing',
      repo_id: officeRepo.id
    })
    const subTask = await waitFor(() => taskByTitle(subTitle), 10000, 250)
    const quinnMade = subTask === undefined ? null : await call(byRole.techlead, 'office_assign_developer', {
      task_id: subTask.id,
      name: 'Quinn',
      repo_id: officeRepo.id
    })
    const quinnAssigned = subTask === undefined ? null : await waitFor(async () => {
      const state = await office()
      const view = state.tasks.find((x) => x.id === subTask.id)
      const developer = view?.developerSession === undefined ? undefined : state.developers.find((d) => d.sessionId === view.developerSession)
      // D110: a per-task developer is named `<name> · <task id>`; a standalone one is the bare name.
      const named = String(developer?.name ?? '')
      return view?.status === 'assigned' && (named === 'Quinn' || named.startsWith('Quinn · ')) ? { view, developer } : null
    }, 20000, 300)
    t.check('D119: office_assign_developer creates a developer and assigns in one call',
      !isError(quinnMade) && !!quinnAssigned, toolText(quinnMade).slice(0, 260))

    // ---------- 6. the Tester of a build task works in the developer's folder
    const quinnLive = quinnAssigned === null ? null : (await ev('window.api.getStore()')).data.sessions.find((s) => s.id === quinnAssigned.developer.sessionId)
    const requestForSub = subTask === undefined ? null : await call(byRole.techlead, 'office_request_test', { task_id: subTask.id })
    const buildTester = subTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(subTask.id)
      const sessions = (await ev('window.api.getStore()')).data.sessions
      const tester = view?.testerSession === undefined ? undefined : sessions.find((s) => s.id === view.testerSession)
      if (tester === undefined || quinnLive === null || typeof tester.cwd !== 'string') return null
      return path.normalize(tester.cwd).toLowerCase() === path.normalize(String(quinnLive.cwd)).toLowerCase() ? tester : null
    }, 30000, 300)
    t.check('D119: the Tester of a build task runs in the developer\'s folder',
      !isError(requestForSub) && !!buildTester, `${buildTester?.cwd} vs ${quinnLive?.cwd}`)

    // ---------- 7. office_get_task reads a task whole, for the BA too
    const baGet = holdTask === undefined ? null : await call(byRole.ba, 'office_get_task', { task_id: holdTask.id })
    t.check('D119: the BA reads a task whole with office_get_task',
      !isError(baGet) && toolText(baGet).includes('A task whose open question blocks a handoff.'), toolText(baGet).slice(0, 240))

    // ---------- 9. a done task whose worktree is not landed is flagged needsMerge
    const subTesterMcp = buildTester === null ? null : await waitFor(() => configForSession(buildTester.id), 30000, 500)
    const subPass = subTesterMcp === null || subTask === undefined ? null : await call(subTesterMcp, 'office_test_report', {
      task_id: subTask.id,
      verdict: 'pass',
      summary: 'D119: the toggle works; checked in the developer folder.',
      commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }]
    })
    const subClosed = subTask === undefined ? null : await call(byRole.techlead, 'office_set_task_status', { task_id: subTask.id, status: 'done' })
    const merged = subTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(subTask.id)
      return view?.status === 'done' ? view : null
    }, 15000, 300)
    t.check('D119: a done task with an unlanded worktree has needsMerge',
      subPass !== null && subClosed !== null && !isError(subPass) && !isError(subClosed) && merged?.needsMerge === true,
      JSON.stringify({ pass: toolText(subPass).slice(0, 100), close: toolText(subClosed).slice(0, 100), status: merged?.status, worktreeId: merged?.worktreeId, needsMerge: merged?.needsMerge }).slice(0, 400))

    // ---------- 10. advisers count their turns
    const advisorsWithSession = (await office()).advisors.filter((a) => a.session !== undefined)
    const turnsOk = advisorsWithSession.length > 0 && advisorsWithSession.every(
      (a) => typeof a.turns === 'number' && Number.isFinite(a.turns) && a.turns >= 0
    )
    t.check('D119: advisers with a session report numeric turn counts', turnsOk,
      advisorsWithSession.map((a) => `${a.role}:${String(a.turns)}`).join(','))

    // ======================================================================== D120 (Office v12)
    // The fixes and the new flow of D120 against the built app: acceptance criteria the Tester checks, the app moving
    // work along by itself, stale reports, the activity log, the reviewer's diff, the developer cap and its queue,
    // Land all, Jira behind a guide, a worktree's copied files and setup, the settings round trip and Continue all.
    const d120Start = (await office()).settings
    /** A settings change through the same IPC the Setup screen saves with (the section restores them at its end). */
    const d120Set = async (patch) => {
      const current = (await office()).settings
      const next = typeof patch === 'function' ? patch(current) : { ...current, ...patch }
      return ev(`window.api.officeSetSettings(${js(next)})`)
    }
    /** The Office MCP config of a session (adviser or developer), once its launch file exists. */
    const d120Config = (sessionId) => waitFor(() => configForSession(sessionId), 30000, 500)
    const d120Call = async (sessionId, name, args) => {
      const config = await d120Config(sessionId)
      return config === null ? { error: { message: `no Office MCP config for ${sessionId}` } } : call(config, name, args)
    }

    // ---------- 1. acceptance criteria reach the task and the Tech Lead's brief
    const criteriaTitle = 'D120 acceptance: invoice totals'
    const criteria = ['Shows a total', 'Handles zero']
    const criteriaSent = await ev(`window.api.officeSubmitTask(${js(criteriaTitle)}, 'A totals page for the invoice list.', ${js(officeRepo.id)}, { acceptance: ${js(criteria)} }).then(() => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const criteriaTask = await waitFor(() => taskByTitle(criteriaTitle), 20000, 400)
    t.check(
      'D120: a submitted task stores its acceptance criteria',
      criteriaSent.ok === true && !!criteriaTask && JSON.stringify(criteriaTask.acceptance) === JSON.stringify(criteria),
      JSON.stringify({ ok: criteriaSent.ok, message: criteriaSent.message, acceptance: criteriaTask?.acceptance }).slice(0, 300)
    )
    const criteriaHandoff = criteriaTask === undefined ? null : await handoffToLead(criteriaTask.id, 'Deliver the invoice totals page.')
    // D119: a brief over the prompt limit goes to a file and the replay shows its path; either place counts.
    const criteriaBriefsDir = path.join(app.userData, 'office', 'briefs')
    const criteriaInBrief = await waitFor(async () => {
      if (await replayHas(leadSession.id, 'Shows a total')) return true
      if (criteriaTask === undefined || !fs.existsSync(criteriaBriefsDir)) return null
      const files = fs.readdirSync(criteriaBriefsDir).filter((name) => name.startsWith(`${criteriaTask.id}-`) && name.endsWith('.md'))
      return files.some((name) => fs.readFileSync(path.join(criteriaBriefsDir, name), 'utf8').includes('Shows a total')) ? true : null
    }, 70000, 500)
    t.check('D120: the Tech Lead\'s brief carries the acceptance criteria', !!criteriaInBrief,
      isError(criteriaHandoff) ? toolText(criteriaHandoff).slice(0, 240) : '')

    // ---------- 2. autoFlow: developer done -> Tester -> back -> Tester -> done closes the sub-task
    snap = await d120Set((current) => ({ ...current, workflow: { ...current.workflow, autoFlow: true, testBeforeDone: true, reviewer: '', maxParallelDevelopers: 0 } }))
    t.check('D120: the app-driven flow is on with the test gate and no reviewer',
      snap.settings.workflow.autoFlow === true && snap.settings.workflow.testBeforeDone === true && snap.settings.workflow.reviewer === '')
    const flowSubTitle = 'D120 flow: add the total row'
    await call(byRole.techlead, 'office_create_task', { title: flowSubTitle, description: 'Add the total row to the invoice list.', parent_id: criteriaTask?.id ?? 'missing', repo_id: officeRepo.id })
    const flowSub = await waitFor(() => taskByTitle(flowSubTitle), 10000, 250)
    const flowDevMade = flowSub === undefined ? null : await call(byRole.techlead, 'office_assign_developer', {
      task_id: flowSub.id,
      name: 'Rina',
      repo_id: officeRepo.id,
      acceptance: ['Works']
    })
    const flowAssigned = flowSub === undefined ? null : await waitFor(async () => {
      const view = await taskNow(flowSub.id)
      return view?.developerSession !== undefined ? view : null
    }, 20000, 300)
    const rinaId = flowAssigned?.developerSession
    t.check('D120: office_assign_developer stores the sub-task criteria and starts a developer',
      !isError(flowDevMade) && !!flowAssigned && JSON.stringify(flowAssigned.acceptance) === JSON.stringify(['Works']),
      JSON.stringify({ answer: toolText(flowDevMade).slice(0, 160), acceptance: flowAssigned?.acceptance }).slice(0, 300))
    const rinaDone = rinaId === undefined ? null : await d120Call(rinaId, 'office_report', {
      task_id: flowSub.id,
      status: 'done',
      message: 'The total row is in and the empty list shows 0.',
      attempt: flowAssigned.attempt
    })
    const testerId = flowSub === undefined ? null : await waitFor(async () => ((await taskNow(flowSub.id))?.testerSession ?? null), 15000, 300)
    const testerSessionNow = testerId === null ? undefined : (await ev('window.api.getStore()')).data.sessions.find((session) => session.id === testerId)
    const testerTold = testerId === null ? null : await waitFor(async () => ((await replayHas(testerId, 'attempt')) ? true : null), 60000, 500)
    await sleep(3000)
    const leadWoken = await replayHas(leadSession.id, `reported on ${String(flowSub?.id)}`)
    t.check('D120: developer done goes to the Tester, not the Tech Lead',
      !isError(rinaDone) && testerSessionNow?.officeRole === 'tester' && !!testerTold && leadWoken === false,
      JSON.stringify({ report: toolText(rinaDone).slice(0, 140), tester: testerSessionNow?.name, testerTold, leadWoken }).slice(0, 400))
    const noCriteria = testerId === null ? null : await d120Call(testerId, 'office_test_report', { task_id: flowSub.id, verdict: 'pass', summary: 'Looks fine.', commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }] })
    t.check('D120: a pass without the criteria is refused',
      !!noCriteria && isError(noCriteria) && /A pass needs every acceptance criterion/i.test(toolText(noCriteria)),
      (toolText(noCriteria) || JSON.stringify(noCriteria)).slice(0, 240))
    const failReport = testerId === null ? null : await d120Call(testerId, 'office_test_report', { task_id: flowSub.id, verdict: 'fail', summary: 'The zero case renders "NaN".' })
    const backWithProblems = rinaId === undefined ? null : await waitFor(async () => ((await replayHas(rinaId, 'found problems')) ? true : null), 60000, 500)
    t.check('D120: a failed test goes back to the developer', !isError(failReport) && !!backWithProblems,
      JSON.stringify({ answer: toolText(failReport).slice(0, 140), back: backWithProblems }).slice(0, 300))
    // ---------- 3. a report for an older dispatch is refused
    const d120StaleReport = rinaId === undefined ? null : await d120Call(rinaId, 'office_report', { task_id: flowSub.id, status: 'done', message: 'Fixed.', attempt: 1 })
    t.check('D120: an older attempt is refused',
      !!d120StaleReport && isError(d120StaleReport) && /newer assignment replaced yours/i.test(toolText(d120StaleReport)),
      (toolText(d120StaleReport) || JSON.stringify(d120StaleReport)).slice(0, 260))
    const attemptNow = flowSub === undefined ? undefined : (await taskNow(flowSub.id))?.attempt
    const rinaDoneAgain = rinaId === undefined ? null : await d120Call(rinaId, 'office_report', {
      task_id: flowSub.id,
      status: 'done',
      message: 'The zero case now shows 0.',
      attempt: attemptNow
    })
    const attemptAgain = flowSub === undefined ? undefined : (await taskNow(flowSub.id))?.attempt
    const testerAgain = testerId === null ? null : await waitFor(async () => ((await replayHas(testerId, `attempt ${String(attemptAgain)}`)) ? true : null), 60000, 500)
    t.check('D120: the Tester gets the fixed work again', !isError(rinaDoneAgain) && !!testerAgain,
      JSON.stringify({ answer: toolText(rinaDoneAgain).slice(0, 140), attempt: attemptAgain, again: testerAgain }).slice(0, 300))
    const passReport = testerId === null ? null : await d120Call(testerId, 'office_test_report', {
      task_id: flowSub.id,
      verdict: 'pass',
      summary: 'Both criteria pass.',
      criteria: [{ index: 0, pass: true, note: 'ok' }],
      commands: [{ command: 'npm test', exitCode: 0, output: 'Tests 42 passed (42)' }]
    })
    const flowClosed = flowSub === undefined ? null : await waitFor(async () => ((await taskNow(flowSub.id))?.status === 'done' ? true : null), 15000, 300)
    t.check('D120: a passing test with every criterion closes the sub-task', !isError(passReport) && !!flowClosed,
      JSON.stringify({ answer: toolText(passReport).slice(0, 160), status: (await taskNow(flowSub?.id ?? ''))?.status }).slice(0, 300))
    const reportRequest = criteriaTask === undefined ? null : await waitFor(async () => ((await replayHas(leadSession.id, `Every sub-task of ${criteriaTask.id}`)) ? true : null), 30000, 500)
    t.check('D120: the Tech Lead is asked for the report of the finished parent', !!reportRequest)

    // ---------- 4. the task activity log has tool calls and the app's own moves
    const activity = flowSub === undefined ? [] : await ev(`window.api.officeTaskActivity(${js(flowSub.id)})`)
    t.check('D120: the task activity log has a tool line and an app-flow line',
      Array.isArray(activity) && activity.some((entry) => entry.kind === 'tool') && activity.some((entry) => entry.kind === 'flow'),
      JSON.stringify((Array.isArray(activity) ? activity : []).map((entry) => entry.kind)).slice(0, 240))

    // ---------- 5. the reviewer reads the diff; changes go back; approve closes
    snap = await d120Set((current) => ({ ...current, workflow: { ...current.workflow, reviewer: 'sa', testBeforeDone: false, autoFlow: true } }))
    t.check('D120: the SA can be the workflow reviewer with the test gate off',
      snap.settings.workflow.reviewer === 'sa' && snap.settings.workflow.testBeforeDone === false && snap.settings.workflow.autoFlow === true)
    await call(byRole.techlead, 'office_create_task', { title: 'D120 review parent', description: 'The parent of the review sub-task.', repo_id: officeRepo.id })
    const reviewParent = await waitFor(() => taskByTitle('D120 review parent'), 10000, 250)
    await call(byRole.techlead, 'office_create_task', {
      title: 'D120 review: the review sub-task',
      description: 'A change the SA reads as a diff.',
      parent_id: reviewParent?.id ?? 'missing',
      repo_id: officeRepo.id
    })
    const reviewSub = await waitFor(() => taskByTitle('D120 review: the review sub-task'), 10000, 250)
    const reviewDevMade = reviewSub === undefined ? null : await call(byRole.techlead, 'office_assign_developer', { task_id: reviewSub.id, name: 'Remy', repo_id: officeRepo.id })
    const reviewAssigned = reviewSub === undefined ? null : await waitFor(async () => {
      const view = await taskNow(reviewSub.id)
      return view?.developerSession !== undefined ? view : null
    }, 20000, 300)
    const remyId = reviewAssigned?.developerSession
    t.check('D120: the review sub-task has its developer', !isError(reviewDevMade) && !!reviewAssigned,
      JSON.stringify({ answer: toolText(reviewDevMade).slice(0, 160), developer: remyId }).slice(0, 280))
    const remyDone = remyId === undefined ? null : await d120Call(remyId, 'office_report', {
      task_id: reviewSub.id,
      status: 'done',
      message: 'The change is ready for review.',
      attempt: reviewAssigned.attempt
    })
    const saId = byRole.sa.mcpServers.office.headers['x-office-session']
    const reviewAsked = saId === undefined ? null : await waitFor(async () => ((await replayHas(saId, 'office_review_report')) ? true : null), 60000, 500)
    const diffFile = reviewSub === undefined ? '' : path.join(officeDir, 'reviews', `${reviewSub.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.diff`)
    t.check('D120: developer done writes the diff and asks the SA to review',
      !isError(remyDone) && !!reviewAsked && diffFile !== '' && fs.existsSync(diffFile),
      JSON.stringify({ answer: toolText(remyDone).slice(0, 140), asked: reviewAsked, diff: diffFile }).slice(0, 360))
    const reviewChanges = reviewSub === undefined ? null : await call(byRole.sa, 'office_review_report', { task_id: reviewSub.id, verdict: 'changes', summary: 'The empty state is missing.' })
    const backToRemy = remyId === undefined ? null : await waitFor(async () => ((await replayHas(remyId, 'found problems')) ? true : null), 60000, 500)
    t.check('D120: review changes go back to the developer', !isError(reviewChanges) && !!backToRemy,
      JSON.stringify({ answer: toolText(reviewChanges).slice(0, 140), back: backToRemy }).slice(0, 300))
    const remyAttempt = reviewSub === undefined ? undefined : (await taskNow(reviewSub.id))?.attempt
    const remyDoneAgain = remyId === undefined ? null : await d120Call(remyId, 'office_report', {
      task_id: reviewSub.id,
      status: 'done',
      message: 'Added the empty state.',
      attempt: remyAttempt
    })
    const saReviewedTwice = saId === undefined ? null : await waitFor(async () => {
      const text = norm(await replayOf(saId))
      return text.split(`Review task ${String(reviewSub?.id)}`).length - 1 >= 2 ? true : null
    }, 60000, 500)
    t.check('D120: the fixed work goes to the SA again', !isError(remyDoneAgain) && !!saReviewedTwice,
      JSON.stringify({ answer: toolText(remyDoneAgain).slice(0, 140), twice: saReviewedTwice }).slice(0, 300))
    const reviewApprove = reviewSub === undefined ? null : await call(byRole.sa, 'office_review_report', { task_id: reviewSub.id, verdict: 'approve', summary: 'The diff matches the task.' })
    const reviewClosed = reviewSub === undefined ? null : await waitFor(async () => ((await taskNow(reviewSub.id))?.status === 'done' ? true : null), 15000, 300)
    t.check('D120: review approve closes the sub-task', !isError(reviewApprove) && !!reviewClosed,
      JSON.stringify({ answer: toolText(reviewApprove).slice(0, 140), status: (await taskNow(reviewSub?.id ?? ''))?.status }).slice(0, 300))
    const baReview = reviewSub === undefined ? null : await call(byRole.ba, 'office_review_report', { task_id: reviewSub.id, verdict: 'approve', summary: 'Should not work.' })
    t.check('D120: a non-reviewer adviser has no office_review_report', !!baReview && isError(baReview), JSON.stringify(baReview).slice(0, 240))
    snap = await d120Set((current) => ({ ...current, workflow: { ...current.workflow, reviewer: '' } }))

    // ---------- 6. the developer cap queues work and starts it when a slot frees
    // Earlier sections left developers holding slots. Their tasks are finished here (the board's task B stays visible
    // for the screenshot, the rest are cancelled) so the cap can be tested with exactly one busy developer.
    snap = await office()
    const d120ActiveDev = snap.tasks.filter(
      (task) =>
        ['planning', 'assigned', 'in-progress', 'pending-question', 'review'].includes(task.status) &&
        task.developerSession !== undefined
    )
    for (const active of d120ActiveDev) {
      if (taskB !== undefined && active.id === taskB.id) {
        const closed = await call(byRole.techlead, 'office_set_task_status', { task_id: active.id, status: 'done' })
        if (isError(closed)) await call(byRole.techlead, 'office_set_task_status', { task_id: active.id, status: 'cancelled' })
      } else {
        await call(byRole.techlead, 'office_set_task_status', { task_id: active.id, status: 'cancelled' })
      }
    }
    const d120SlotsFree = await waitFor(async () => ((await office()).developerSlots?.running === 0 ? true : null), 15000, 300)
    t.check('D120: the earlier developer work is closed so one slot can be tested', !!d120SlotsFree,
      JSON.stringify((await office()).developerSlots))
    snap = await d120Set((current) => ({ ...current, workflow: { ...current.workflow, maxParallelDevelopers: 1, testBeforeDone: false, reviewer: '' } }))
    t.check('D120: the developer cap can be set to one', snap.settings.workflow.maxParallelDevelopers === 1)
    const busyTitle = 'D120 queue: the work that holds the slot'
    await call(byRole.techlead, 'office_create_task', { title: busyTitle, description: 'Hold the only developer slot.', repo_id: officeRepoB?.id })
    const busyTask = await waitFor(() => taskByTitle(busyTitle), 10000, 250)
    const busyMade = busyTask === undefined ? null : await call(byRole.techlead, 'office_assign_developer', { task_id: busyTask.id, name: 'SlotOne', repo_id: officeRepoB?.id })
    const busyAssigned = busyTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(busyTask.id)
      return view?.developerSession !== undefined ? view : null
    }, 30000, 300)
    t.check('D120: the first developer takes the only slot', !isError(busyMade) && !!busyAssigned,
      JSON.stringify({ answer: toolText(busyMade).slice(0, 160), developer: busyAssigned?.developerSession }).slice(0, 300))
    const queuedTitle = 'D120 queue: the work that waits'
    await call(byRole.techlead, 'office_create_task', { title: queuedTitle, description: 'Wait for a developer slot.', repo_id: officeRepoB?.id })
    const queuedTask = await waitFor(() => taskByTitle(queuedTitle), 10000, 250)
    const developersBefore = (await ev('window.api.getStore()')).data.sessions.filter(
      (session) => session.officeRole === 'developer' && session.closedAt === undefined
    ).length
    const queuedMade = queuedTask === undefined ? null : await call(byRole.techlead, 'office_assign_developer', { task_id: queuedTask.id, name: 'SlotTwo', repo_id: officeRepoB?.id })
    const queuedView = queuedTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(queuedTask.id)
      return view?.queuedDeveloper !== undefined ? view : null
    }, 15000, 300)
    const developersAfter = (await ev('window.api.getStore()')).data.sessions.filter(
      (session) => session.officeRole === 'developer' && session.closedAt === undefined
    ).length
    snap = await office()
    t.check('D120: with the slot full the work is queued and no session starts',
      !!queuedView && (snap.developerSlots?.queued ?? 0) >= 1 && developersAfter === developersBefore,
      JSON.stringify({
        queued: queuedView?.queuedDeveloper,
        slots: snap.developerSlots,
        developers: `${developersBefore} -> ${developersAfter}`,
        answer: toolText(queuedMade).slice(0, 160)
      }).slice(0, 420))
    const busyClosed = busyTask === undefined ? null : await call(byRole.techlead, 'office_set_task_status', { task_id: busyTask.id, status: 'cancelled' })
    const queueStarted = queuedTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(queuedTask.id)
      return view?.developerSession !== undefined && view.queuedDeveloper === undefined ? view : null
    }, 10000, 300)
    t.check('D120: closing the busy task starts the queued developer within 10 s', !isError(busyClosed) && !!queueStarted,
      JSON.stringify({ close: toolText(busyClosed).slice(0, 100), view: queueStarted ?? (await taskNow(queuedTask?.id ?? '')) }).slice(0, 400))

    // ---------- 7. Land all merges every done task of the repo (the queued developer's commit)
    const queueDevId = queueStarted?.developerSession
    const queueStore = (await ev('window.api.getStore()')).data
    const queueDevSession = queueStore.sessions.find((session) => session.id === queueDevId)
    const queueTree = queueStore.worktrees?.find((tree) => tree.id === queueDevSession?.worktreeId)
    if (queueDevSession !== undefined && typeof queueDevSession.cwd === 'string' && fs.existsSync(queueDevSession.cwd)) {
      fs.writeFileSync(path.join(queueDevSession.cwd, 'QUEUED.md'), 'the queued developer committed this\n')
      git(queueDevSession.cwd, 'add', 'QUEUED.md')
      git(queueDevSession.cwd, 'commit', '-q', '-m', 'The queued developer commits')
    }
    const queuedClosed = queuedTask === undefined ? null : await call(byRole.techlead, 'office_set_task_status', { task_id: queuedTask.id, status: 'done' })
    const landAll = await ev(`window.api.officeLandAll(${js(officeRepoB?.id ?? '')}).then((s) => ({ ok: true, task: s.tasks.find((x) => x.id === ${js(queuedTask?.id ?? '')}) }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    t.check('D120: Land all lands the done task with a committed worktree',
      !isError(queuedClosed) && landAll.ok === true && !!landAll.task?.landed,
      JSON.stringify({ close: toolText(queuedClosed).slice(0, 80), land: landAll.task?.landed, message: landAll.message, worktree: queueTree?.path }).slice(0, 420))
    snap = await d120Set((current) => ({ ...current, workflow: { ...current.workflow, maxParallelDevelopers: 0 } }))

    // ---------- 8. Jira stays off until the person writes a guide
    snap = await office()
    if ((snap.settings.jiraGuide ?? '') !== '') snap = await d120Set({ jiraGuide: '' })
    const jiraRefused = await refused(`window.api.officeImportJira(['ABC-1'], null)`)
    t.check('D120: Jira import is refused while the guide is empty', /Jira guide/i.test(jiraRefused), jiraRefused.slice(0, 200))
    snap = await d120Set({ jiraGuide: 'Use the Jira CLI: jira issue view <id>, then comment with jira issue comment <id>.' })
    t.check('D120: the Jira guide saves', (snap.settings.jiraGuide ?? '').includes('jira issue view'))
    const jiraImport = await ev(`window.api.officeImportJira(['ABC-1', 'ABC-2'], null)`)
    const jiraTasks = jiraImport.tasks.filter((task) => task.ticketId === 'ABC-1' || task.ticketId === 'ABC-2')
    t.check('D120: importing Jira tickets makes backlog tasks',
      jiraTasks.length === 2 && jiraTasks.every((task) => task.status === 'backlog') &&
        ['ABC-1', 'ABC-2'].every((ticket) => jiraTasks.some((task) => task.ticketId === ticket)),
      JSON.stringify(jiraTasks.map((task) => [task.ticketId, task.status])).slice(0, 220))
    const jiraAgain = await ev(`window.api.officeImportJira(['ABC-1'], null)`)
    const jiraAgainTasks = jiraAgain.tasks.filter((task) => task.ticketId === 'ABC-1' || task.ticketId === 'ABC-2')
    t.check('D120: importing the same ticket again adds no task', jiraAgainTasks.length === 2, String(jiraAgainTasks.length))
    snap = await d120Set({ jiraGuide: d120Start.jiraGuide ?? '' })

    // ---------- 9. a new worktree gets the repo's copied files and its setup
    fs.writeFileSync(path.join(officeRepo.path, '.env.e2e'), 'E2E=1\n')
    const setupCommand = 'node -e "require(\'fs\').writeFileSync(\'setup-ran.txt\',\'ok\')"'
    const currentRepoCommands = (await office()).settings.repoCommands ?? {}
    snap = await d120Set({
      repoCommands: {
        ...currentRepoCommands,
        [officeRepo.id]: { test: '', build: '', setup: setupCommand, copyFiles: ['.env.e2e'] }
      }
    })
    t.check('D120: the repo setup commands save', snap.settings.repoCommands?.[officeRepo.id]?.setup === setupCommand)
    await call(byRole.techlead, 'office_create_task', {
      title: 'D120 setup: a prepared worktree',
      description: 'The worktree needs .env.e2e and the setup command.',
      repo_id: officeRepo.id
    })
    const setupTask = await waitFor(() => taskByTitle('D120 setup: a prepared worktree'), 10000, 250)
    const setupDevMade = setupTask === undefined ? null : await call(byRole.techlead, 'office_assign_developer', { task_id: setupTask.id, name: 'SetupDev', repo_id: officeRepo.id })
    const setupDev = setupTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(setupTask.id)
      if (view?.developerSession === undefined) return null
      const session = (await ev('window.api.getStore()')).data.sessions.find((candidate) => candidate.id === view.developerSession)
      return session === undefined ? null : { view, session }
    }, 30000, 300)
    const setupFiles = setupDev === null ? null : await waitFor(() => {
      if (!fs.existsSync(path.join(setupDev.session.cwd, '.env.e2e'))) return null
      if (!fs.existsSync(path.join(setupDev.session.cwd, 'setup-ran.txt'))) return null
      return true
    }, 30000, 300)
    t.check('D120: a new worktree has the copied .env.e2e and setup-ran.txt',
      !isError(setupDevMade) && !!setupFiles, `folder ${setupDev?.session.cwd ?? '(none)'}`)
    const setupNotes = setupTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(setupTask.id)
      return view?.notes.some((note) => note.includes('Worktree setup')) ? true : null
    }, 15000, 300)
    t.check('D120: the task notes say the worktree setup ran', !!setupNotes,
      JSON.stringify((await taskNow(setupTask?.id ?? ''))?.notes ?? []).slice(-320))
    snap = await d120Set({ repoCommands: d120Start.repoCommands ?? {} })

    // ---------- 10. the D120 settings round trip, and the Setup screen's auto-flow text
    const beforeRound = (await office()).settings
    const roundTrip = await ev(`window.api.officeSetSettings(${js({
      ...beforeRound,
      jiraGuide: 'x',
      autoContinueAfterRestart: true,
      templates: { ...beforeRound.templates, ba: { ...(beforeRound.templates.ba ?? {}), effort: 'low' } },
      workflow: { ...beforeRound.workflow, autoFlow: false, landMode: 'pr', autoLand: true, maxParallelDevelopers: 3 }
    })})`)
    t.check('D120: the D120 settings round trip through officeState',
      roundTrip.settings.workflow.autoFlow === false &&
        roundTrip.settings.workflow.landMode === 'pr' &&
        roundTrip.settings.workflow.autoLand === true &&
        roundTrip.settings.workflow.maxParallelDevelopers === 3 &&
        roundTrip.settings.jiraGuide === 'x' &&
        roundTrip.settings.autoContinueAfterRestart === true &&
        roundTrip.settings.templates?.ba?.effort === 'low',
      JSON.stringify({
        workflow: roundTrip.settings.workflow,
        jiraGuide: roundTrip.settings.jiraGuide,
        restart: roundTrip.settings.autoContinueAfterRestart,
        ba: roundTrip.settings.templates?.ba
      }).slice(0, 420))
    const restoredRound = await ev(`window.api.officeSetSettings(${js(beforeRound)})`)
    t.check('D120: the round-trip settings are restored',
      restoredRound.settings.workflow.autoFlow !== false &&
        (restoredRound.settings.jiraGuide ?? '') === (beforeRound.jiraGuide ?? '') &&
        (restoredRound.settings.templates?.ba?.effort ?? '') === (beforeRound.templates?.ba?.effort ?? '') &&
        (restoredRound.settings.workflow.maxParallelDevelopers ?? 0) === (beforeRound.workflow.maxParallelDevelopers ?? 0))
    await openSetup()
    const autoFlowText = await waitFor(() => ev(`(() => {
      const flow = document.querySelector('[data-office-flow]')
      return flow && flow.innerText.includes('The app moves tasks along by itself') ? true : null
    })()`), 8000, 200)
    t.check('D120: the Office setup screen shows "The app moves tasks along by itself"', !!autoFlowText)
    await closeDialogs()

    // ---------- 11. Continue all
    const continueAll = await ev(`window.api.officeContinueAll().then((s) => ({ ok: true, tasks: s.tasks.length }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    t.check('D120: Continue all resolves with a snapshot', continueAll.ok === true && typeof continueAll.tasks === 'number', JSON.stringify(continueAll))

    // ['D120'] the section leaves every setting as it found it for the rest of the suite.
    const finalRestore = await ev(`window.api.officeSetSettings(${js(d120Start)}).then(() => ({ ok: true }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    t.check('D120: the section leaves the Office settings as it found them', finalRestore.ok === true, JSON.stringify(finalRestore).slice(0, 240))

    // ======================================================================== D121 (Office flow from a prompt)
    // The person's own flow against the built app: a broken plan is refused, a valid one saves and reads back, a task
    // takes its keyword route or the default, Office setup shows the saved flow, Compile refuses an empty prompt, and
    // removing the plan puts new tasks back on the built-in flow. The section restores the settings at its end.
    const d121Start = (await office()).settings
    const d121Plan = {
      prompt: 'Docs: a developer, then SA reviews, then a report. Everything else: a developer, then the Tester, then land.',
      routes: [
        {
          id: 'docs',
          name: 'Docs',
          match: { intent: 'build', keywords: ['docs'] },
          steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }, { kind: 'report' }]
        },
        {
          id: 'default',
          name: 'Default',
          match: { intent: 'build' },
          steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land' }]
        }
      ],
      defaultRouteId: 'default',
      compiledAt: 1700000000000
    }

    // ---------- 1. a route with zero steps is refused, naming the person's flow
    const d121Broken = await refused(`window.api.officeSetSettings(${js({
      ...d121Start,
      flowPlan: { ...d121Plan, routes: [{ id: 'empty', name: 'Empty', match: {}, steps: [] }], defaultRouteId: '' }
    })})`)
    t.check('D121: saving a flow whose route has no steps is refused with "Your flow"', /Your flow/i.test(d121Broken),
      String(d121Broken).slice(0, 260))

    // ---------- 2. a valid flow saves through the same IPC the Setup screen uses and reads back
    const d121Saved = await d120Set({ flowPlan: d121Plan })
    const d121PlanNow = d121Saved.settings.flowPlan
    t.check('D121: a valid flow saves and reads back',
      JSON.stringify(d121PlanNow?.routes?.map((route) => route.id)) === JSON.stringify(['docs', 'default']) &&
        d121PlanNow?.defaultRouteId === 'default' &&
        d121PlanNow?.prompt === d121Plan.prompt &&
        d121PlanNow?.compiledAt === d121Plan.compiledAt,
      JSON.stringify(d121PlanNow).slice(0, 340))

    // ---------- 3. the keyword route wins for "docs", another task gets the default route
    const d121DocsTitle = 'D121 docs: the keyword route'
    const d121PlainTitle = 'D121 plain: the default route'
    await ev(`window.api.officeSubmitTask(${js(d121DocsTitle)}, 'Update the README for the new flow.', ${js(officeRepo.id)}, { backlog: true })`)
    await ev(`window.api.officeSubmitTask(${js(d121PlainTitle)}, 'A small change with no keyword.', ${js(officeRepo.id)}, { backlog: true })`)
    const d121DocsTask = await waitFor(() => taskByTitle(d121DocsTitle), 10000, 250)
    const d121PlainTask = await waitFor(() => taskByTitle(d121PlainTitle), 10000, 250)
    t.check('D121: a task with the keyword takes its route, another the default route',
      d121DocsTask?.flowRouteId === 'docs' && d121PlainTask?.flowRouteId === 'default',
      JSON.stringify({ docs: d121DocsTask?.flowRouteId, plain: d121PlainTask?.flowRouteId }).slice(0, 240))

    // ---------- 4. Office setup shows the "Your flow" section and the saved plan
    await openSetup()
    const d121SetupText = await waitFor(() => ev(`(() => {
      const heading = document.getElementById('office-flow-title')
      const status = document.querySelector('section[aria-labelledby="office-flow-title"] [data-office-flow-status]')
      const text = status ? status.textContent : ''
      return heading && heading.textContent.trim() === 'Your flow' && text.includes('Using your flow') && text.includes('2 routes') ? text : null
    })()`), 8000, 200)
    t.check('D121: the Office setup screen shows "Your flow" with the saved routes', d121SetupText !== null,
      String(d121SetupText ?? '').slice(0, 240))
    await closeDialogs()

    // ---------- 5. Compile refuses an empty prompt before it asks the PM
    const d121Empty = await refused(`window.api.officeCompileFlow('')`)
    t.check('D121: officeCompileFlow refuses an empty prompt', /Write the flow first/i.test(d121Empty),
      String(d121Empty).slice(0, 240))

    // ---------- 6. removing the flow puts new tasks back on the built-in flow
    const d121BeforeRemove = (await office()).settings
    const { flowPlan: _d121Dropped, ...d121NoFlowSettings } = d121BeforeRemove
    const d121Removed = await ev(`window.api.officeSetSettings(${js(d121NoFlowSettings)}).then((s) => ({ ok: true, hasFlow: s.settings.flowPlan !== undefined }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const d121NoFlowTitle = 'D121 built-in: no flow plan'
    await ev(`window.api.officeSubmitTask(${js(d121NoFlowTitle)}, 'A task after the plan was removed.', ${js(officeRepo.id)}, { backlog: true })`)
    const d121NoFlowTask = await waitFor(() => taskByTitle(d121NoFlowTitle), 10000, 250)
    t.check('D121: removing the flow leaves a new task with no flowRouteId',
      d121Removed.ok === true && d121Removed.hasFlow === false && d121NoFlowTask !== undefined && d121NoFlowTask.flowRouteId === undefined,
      JSON.stringify({ removed: d121Removed, flowRouteId: d121NoFlowTask?.flowRouteId }).slice(0, 300))

    // ['D121'] the section leaves every setting as it found it for the rest of the suite.
    await ev(`window.api.officeSetSettings(${js(d121Start)})`)

    // ======================================================================== D122 (Office v14)
    // The v14 checks against the built app: a saved flow plan gets a version that a changed plan bumps, a task keeps a
    // copy of the route and version it was submitted with, a step naming a switched-off adviser warns, review findings
    // decide the verdict by severity, a PASS needs command output on a repo task, a handoff records the PM's size, the
    // Metrics IPC has a real window, and both new UI controls render. The section restores the settings at its end.
    const d122Start = (await office()).settings
    /** A settings save through the Setup screen's IPC; a failure is returned, so one bad check does not stop the rest. */
    const d122Set = async (patch) => {
      try {
        return await d120Set(patch)
      } catch (error) {
        return { settings: (await office()).settings, flowWarnings: [], error: String((error && error.message) || error) }
      }
    }
    const d122Plan = {
      prompt: 'D122: copy the route onto the task, and warn when a route names an adviser who is off.',
      routes: [
        {
          id: 'copytest',
          name: 'Copy test',
          match: { intent: 'build', keywords: ['d122copy'] },
          steps: [{ kind: 'develop' }, { kind: 'report' }]
        },
        {
          id: 'warn',
          name: 'Warn test',
          match: { intent: 'build' },
          steps: [{ kind: 'develop' }, { kind: 'review', role: 'sa' }, { kind: 'report' }]
        }
      ],
      defaultRouteId: 'warn',
      compiledAt: 1700000000001
    }

    // ---------- 1. a saved plan gets a version, and a changed plan bumps it
    const d122SavedA = await d122Set({ flowPlan: d122Plan })
    const d122VersionA = d122SavedA.settings.flowPlan?.version
    const d122SavedB = await d122Set({ flowPlan: { ...d122Plan, prompt: `${d122Plan.prompt} (changed)` } })
    const d122VersionB = d122SavedB.settings.flowPlan?.version
    t.check(
      'D122: saving a flow plan sets plan.version and a changed plan bumps it',
      Number.isInteger(d122VersionA) && d122VersionA >= 1 && Number.isInteger(d122VersionB) && d122VersionB > d122VersionA,
      JSON.stringify({ first: d122VersionA, changed: d122VersionB, error: d122SavedB.error }).slice(0, 260)
    )

    // ---------- 2. a task copies the route and version; a later plan change leaves its copy alone
    const d122CopyTitle = 'D122 d122copy: the copied route'
    await ev(`window.api.officeSubmitTask(${js(d122CopyTitle)}, 'A task whose route must stay as submitted.', ${js(officeRepo.id)}, { backlog: true })`)
    const d122CopyTask = await waitFor(() => taskByTitle(d122CopyTitle), 10000, 250)
    const d122CopyRoute = d122CopyTask?.flowRoute
    const d122SavedC = await d122Set({
      flowPlan: {
        ...d122Plan,
        prompt: `${d122Plan.prompt} (changed twice)`,
        routes: [
          { ...d122Plan.routes[0], name: 'Copy test v2', steps: [{ kind: 'develop' }, { kind: 'test' }, { kind: 'land' }] },
          d122Plan.routes[1]
        ]
      }
    })
    const d122VersionC = d122SavedC.settings.flowPlan?.version
    const d122CopyTaskAfter = d122CopyTask === undefined ? undefined : await taskNow(d122CopyTask.id)
    t.check(
      'D122: a submitted task keeps its copied flowRoute and flowVersion after the plan changes',
      d122CopyTask !== undefined &&
        d122CopyRoute?.id === 'copytest' &&
        d122CopyTask.flowVersion === d122VersionB &&
        d122CopyTaskAfter?.flowVersion === d122VersionB &&
        JSON.stringify(d122CopyTaskAfter?.flowRoute) === JSON.stringify(d122CopyRoute) &&
        Number.isInteger(d122VersionC) && d122VersionC > d122VersionB,
      JSON.stringify({
        route: d122CopyRoute,
        version: d122CopyTask?.flowVersion,
        after: d122CopyTaskAfter?.flowRoute,
        afterVersion: d122CopyTaskAfter?.flowVersion,
        versionC: d122VersionC,
        error: d122SavedC.error
      }).slice(0, 420)
    )

    // ---------- 3. a review step naming a switched-off adviser warns in the snapshot
    const d122WarnSnap = await d122Set((current) => ({
      ...current,
      workflow: { ...current.workflow, disabledRoles: [...new Set([...current.workflow.disabledRoles, 'sa'])] }
    }))
    const d122Warn = (d122WarnSnap.flowWarnings ?? []).find(
      (warning) => warning.routeId === 'warn' && /switched off/i.test(warning.text)
    )
    t.check(
      'D122: a plan step naming a disabled adviser shows a flowWarnings entry',
      d122Warn !== undefined,
      JSON.stringify(d122WarnSnap.flowWarnings ?? []).slice(0, 320)
    )
    await d122Set((current) => ({
      ...current,
      workflow: { ...current.workflow, disabledRoles: d122Start.workflow.disabledRoles ?? [] }
    }))

    // ---------- 4. review findings decide the verdict: minor approves, blocking keeps changes
    // No flow plan here, so the built-in reviewer is the one the workflow names; auto-flow is off, so a review never closes.
    await d122Set((current) => {
      const { flowPlan: _d122DroppedPlan, ...rest } = current
      return {
        ...rest,
        workflow: {
          ...current.workflow,
          autoFlow: false,
          reviewer: 'sa',
          testBeforeDone: false,
          maxParallelDevelopers: 0,
          disabledRoles: current.workflow.disabledRoles.filter((role) => role !== 'sa')
        }
      }
    })
    const d122ReviewTitle = 'D122 review: findings decide'
    await call(byRole.techlead, 'office_create_task', {
      title: d122ReviewTitle,
      description: 'A change the SA reviews by severity.',
      repo_id: officeRepo.id
    })
    const d122ReviewTask = await waitFor(() => taskByTitle(d122ReviewTitle), 10000, 250)
    const d122ReviewDev = d122ReviewTask === undefined ? null : await call(byRole.techlead, 'office_assign_developer', {
      task_id: d122ReviewTask.id,
      name: 'D122FindDev',
      repo_id: officeRepo.id
    })
    const d122ReviewAssigned = d122ReviewTask === undefined ? null : await waitFor(async () => {
      const view = await taskNow(d122ReviewTask.id)
      return view?.developerSession !== undefined ? view : null
    }, 30000, 300)
    const d122Minor = d122ReviewTask === undefined ? null : await call(byRole.sa, 'office_review_report', {
      task_id: d122ReviewTask.id,
      verdict: 'changes',
      summary: 'Read the diff; only small notes.',
      findings: [{ path: 'src/app.ts', severity: 'minor', note: 'A small naming nit.' }]
    })
    const d122AfterMinor = d122ReviewTask === undefined ? undefined : await taskNow(d122ReviewTask.id)
    const d122Blocking = d122ReviewTask === undefined ? null : await call(byRole.sa, 'office_review_report', {
      task_id: d122ReviewTask.id,
      verdict: 'approve',
      summary: 'One finding loses data.',
      findings: [{ path: 'src/app.ts', severity: 'blocking', note: 'The empty state loses the saved value.' }]
    })
    const d122AfterBlocking = d122ReviewTask === undefined ? undefined : await taskNow(d122ReviewTask.id)
    t.check(
      'D122: minor findings store an approve, a blocking finding keeps changes',
      !isError(d122ReviewDev) && !!d122ReviewAssigned &&
        !isError(d122Minor) && d122AfterMinor?.review?.verdict === 'approve' &&
        !isError(d122Blocking) && d122AfterBlocking?.review?.verdict === 'changes',
      JSON.stringify({
        dev: toolText(d122ReviewDev).slice(0, 80),
        minor: toolText(d122Minor).slice(0, 100),
        minorVerdict: d122AfterMinor?.review?.verdict,
        blocking: toolText(d122Blocking).slice(0, 100),
        blockingVerdict: d122AfterBlocking?.review?.verdict
      }).slice(0, 460)
    )

    // ---------- 5. a PASS on a repo task without command output is refused
    const d122ProofTitle = 'D122 proof: a pass needs output'
    await call(byRole.techlead, 'office_create_task', {
      title: d122ProofTitle,
      description: 'The Tester must show the command output.',
      repo_id: officeRepo.id
    })
    const d122ProofTask = await waitFor(() => taskByTitle(d122ProofTitle), 10000, 250)
    const d122ProofDev = d122ProofTask === undefined ? null : await call(byRole.techlead, 'office_assign_developer', {
      task_id: d122ProofTask.id,
      name: 'D122ProofDev',
      repo_id: officeRepo.id
    })
    await (d122ProofTask === undefined ? null : waitFor(async () => {
      const view = await taskNow(d122ProofTask.id)
      return view?.developerSession !== undefined ? view : null
    }, 30000, 300))
    const d122TestRequest = d122ProofTask === undefined ? null : await call(byRole.techlead, 'office_request_test', {
      task_id: d122ProofTask.id
    })
    const d122TesterId = d122ProofTask === undefined ? null : await waitFor(async () => ((await taskNow(d122ProofTask.id))?.testerSession ?? null), 20000, 300)
    const d122NoProof = d122TesterId === null ? null : await d120Call(d122TesterId, 'office_test_report', {
      task_id: d122ProofTask.id,
      verdict: 'pass',
      summary: 'Looks fine.'
    })
    t.check(
      'D122: a PASS on a repo task without command output is refused with a readable error',
      !isError(d122ProofDev) && !isError(d122TestRequest) && d122TesterId !== null &&
        !!d122NoProof && isError(d122NoProof) && /output of at least one command|proof/i.test(toolText(d122NoProof)),
      (toolText(d122NoProof) || JSON.stringify(d122NoProof)).slice(0, 320)
    )

    // ---------- 6. office_handoff records the PM's size on the task
    const d122SizeTitle = 'D122 size: the PM found it small'
    await call(byRole.techlead, 'office_create_task', {
      title: d122SizeTitle,
      description: 'A small task the PM sizes at handoff.',
      repo_id: officeRepo.id
    })
    const d122SizeTask = await waitFor(() => taskByTitle(d122SizeTitle), 10000, 250)
    const d122SizeHandoff = d122SizeTask === undefined ? null : await call(byRole.pm, 'office_handoff', {
      task_id: d122SizeTask.id,
      role: 'techlead',
      expected: 'Deliver the small change.',
      size: 'S'
    })
    const d122SizeAfter = d122SizeTask === undefined ? undefined : await taskNow(d122SizeTask.id)
    t.check(
      'D122: office_handoff with size S stores the size on the task',
      !isError(d122SizeHandoff) && d122SizeAfter?.size === 'S',
      JSON.stringify({ answer: toolText(d122SizeHandoff).slice(0, 160), size: d122SizeAfter?.size }).slice(0, 300)
    )

    // ---------- 7. officeMetrics takes a 1..365 window and refuses 0
    const d122Metrics = await ev(`window.api.officeMetrics(7).then((m) => ({ ok: true, days: m.days, done: m.tasksDone, rate: m.firstPassRate }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`)
    const d122MetricsZero = await refused(`window.api.officeMetrics(0)`)
    t.check(
      'D122: officeMetrics(7) reports its window and officeMetrics(0) is refused',
      d122Metrics.ok === true && d122Metrics.days === 7 && typeof d122Metrics.done === 'number' &&
        /whole number from 1 to 365/i.test(d122MetricsZero),
      JSON.stringify({ metrics: d122Metrics, zero: String(d122MetricsZero).slice(0, 160) }).slice(0, 360)
    )

    // ---------- 8. the two new UI controls render: the Metrics tab and Your flow's Edit / Dry run
    await d122Set({ flowPlan: d122Plan })
    // D145: expand Reports first (collapsed by default).
    const reportsOpen = await ev(`document.querySelector('[data-office-reports-body]') ? true : false`)
    if (!reportsOpen) {
      await click(`document.querySelector('[data-office-reports-toggle]')`, 'expand Reports for Metrics')
      await waitFor(() => ev(`document.querySelector('[data-office-reports-body]') ? true : null`), 8000, 200)
    }
    const d122MetricsTab = await waitFor(() => ev(`(() => {
      const tab = document.querySelector('[data-office-report-tab="metrics"]')
      return tab && /Metrics/.test(tab.innerText) ? true : null
    })()`), 8000, 200)
    if (d122MetricsTab) await click(`document.querySelector('[data-office-report-tab="metrics"]')`, 'Reports Metrics tab')
    const d122MetricsShown = d122MetricsTab ? await waitFor(() => ev(`(() => {
      const view = document.querySelector('[data-office-metrics]')
      return view && /First-pass/i.test(view.innerText) ? true : null
    })()`), 8000, 300) : null
    await openSetup()
    const d122EditDry = await waitFor(() => ev(`(() => {
      const section = document.querySelector('section[aria-labelledby="office-flow-title"]')
      if (!section) return null
      const edit = section.querySelector('[data-office-flow-edit]')
      const dry = section.querySelector('[data-office-flow-dry]')
      const summary = dry && dry.querySelector('summary')
      return edit && /Edit/i.test(edit.innerText) && summary && /Dry run/i.test(summary.innerText) &&
        /First-pass|Dry run|Edit your flow/.test(section.innerText) ? true : null
    })()`), 8000, 250)
    t.check(
      'D122: Office Reports shows a Metrics tab and Your flow has Edit and Dry run',
      !!d122MetricsShown && !!d122EditDry,
      JSON.stringify({ tab: d122MetricsTab, metrics: d122MetricsShown, editDry: d122EditDry }).slice(0, 300)
    )
    await closeDialogs()

    // ['D122'] the section leaves every setting as it found it for the rest of the suite.
    await ev(`window.api.officeSetSettings(${js(d122Start)})`)

    // ---------- D145: Question hub always shows free-text; Setup has Auto-start backlog; FIFO auto-start
    await call(byRole.techlead, 'office_raise_question', {
      task_id: d122SizeTask.id,
      context: 'D145 free-text check.',
      questions: [
        {
          text: 'Pick a colour?',
          kind: 'single',
          options: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }],
          allow_other: false,
          recommended: 'red'
        }
      ]
    })
    const freeText = await waitFor(() => ev(`(() => {
      const card = document.querySelector('[data-office-questions] [data-office-question]')
      if (!card) return null
      const label = [...card.querySelectorAll('label')].find((el) => /Your answer/i.test(el.textContent || ''))
      const input = card.querySelector('textarea, input[type="text"]')
      return label && input ? true : null
    })()`), 10000, 250)
    t.check('D145: Question hub always shows a free-text Your answer field', !!freeText)

    await openSetup()
    const autoStartSwitch = await waitFor(() => ev(`document.querySelector('[data-office-auto-start-backlog]') ? true : null`), 8000, 200)
    t.check('D145: Setup shows Auto-start backlog', !!autoStartSwitch)
    await closeDialogs()

    // Auto-start: clear open work, then a new backlog item starts itself when the board is clear.
    for (const task of (await office()).tasks) {
      if (task.status === 'backlog' || task.status === 'done' || task.status === 'cancelled') continue
      await ev(`window.api.officeTaskAction(${js(task.id)}, 'cancel')`).catch(() => undefined)
    }
    const autoTitle = 'D145 auto-start backlog item'
    const autoMade = await ev(
      `window.api.officeSubmitTask(${js(autoTitle)}, 'Oldest first when the board is clear.', ${js(officeRepo.id)}, { backlog: true, priority: 2 })`
    )
    const autoId = autoMade.tasks.find((x) => x.title === autoTitle)?.id
    const autoStarted =
      autoId === undefined
        ? null
        : await waitFor(async () => {
            const next = await taskNow(autoId)
            return next && next.status !== 'backlog' ? next.status : null
          }, 20000, 400)
    t.check(
      'D145: Auto-start backlog starts the next backlog task when the board is clear',
      autoStarted === 'planning',
      String(autoStarted)
    )

    // ---------- screenshot
    if (process.env.E2E_SHOT_DIR) {
      fs.mkdirSync(process.env.E2E_SHOT_DIR, { recursive: true })
      const shotTo = async (name) => {
        await sleep(600)
        const shot = await app.send('Page.captureScreenshot', { format: 'png' })
        fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, name), Buffer.from(shot.result.data, 'base64'))
      }
      const escape = async () => {
        await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await sleep(400)
      }
      await shotTo('office.png')
      // D104 screens: a plan waiting for approval (card + drawer), a hold with no question left, the error banner,
      // the plan switch in Setup, the phone card with its links, and the phone page itself.
      const shotWf = (await office()).settings.workflow
      await ev(`window.api.officeSetSettings({ ...${JSON.stringify((await office()).settings)}, workflow: { ...${JSON.stringify(shotWf)}, approvePlan: true } })`)
      await call(byRole.techlead, 'office_create_task', { title: 'Add CSV export to reports', description: 'Export the monthly report as CSV.' })
      const planTask = await waitFor(() => taskByTitle('Add CSV export to reports'), 10000, 250)
      await call(byRole.techlead, 'office_submit_plan', {
        task_id: planTask.id,
        plan: '## Approach\nReuse the report query and stream rows as CSV.\n\n## Sub-tasks\n1. `src/reports/csv.ts`: the serializer (DBA reviewed the query).\n2. `src/ui/ReportPage.tsx`: an Export button.\n\n## Risks\nLarge months: stream instead of building the whole file.'
      })
      await waitFor(async () => ((await taskByTitle('Add CSV export to reports'))?.plan?.status === 'waiting' ? true : null), 8000, 250)
      await ev(`window.api.officeSetSettings({ ...${JSON.stringify((await office()).settings)}, remoteAnswers: { enabled: true, port: 1 } })`).catch(() => undefined)
      await shotTo('v4-board.png')
      await click(`document.querySelector('[data-office-task=${js(planTask.id)}]')`, 'plan task card')
      await waitFor(() => ev(`document.querySelector('[data-office-task-drawer]') ? true : null`), 8000, 200)
      await shotTo('v4-drawer-plan.png')
      await escape()
      await click(`document.querySelector('[data-office-task=${js(taskB.id)}]')`, 'task B card')
      await waitFor(() => ev(`document.querySelector('[data-office-task-drawer]') ? true : null`), 8000, 200)
      await shotTo('v4-drawer-timeline.png')
      await escape()
      await openSetup()
      await shotTo('v4-setup.png')
      await closeDialogs()
      const freePort = await new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, () => { const p = srv.address().port; srv.close(() => resolve(p)) }) })
      await ev(`window.api.officeSetSettings({ ...${JSON.stringify((await office()).settings)}, remoteAnswers: { enabled: true, port: ${freePort} } })`)
      await call(byRole.techlead, 'office_raise_question', {
        task_id: planTask.id,
        context: 'The DBA and the BA could not decide.',
        questions: [
          { text: 'Which separator should the CSV use?', kind: 'single', options: [{ id: 'comma', label: 'Comma' }, { id: 'semicolon', label: 'Semicolon', description: 'Excel in many European locales' }], recommended: 'comma' },
          { text: 'Include the totals row?', kind: 'confirm', recommended: 'yes' }
        ]
      })
      await openSettings()
      await waitFor(() => ev(`document.querySelector('[data-office-remote]') ? true : null`), 8000, 200)
      await ev(`document.querySelector('[data-office-remote]').scrollIntoView({ block: 'center' })`)
      await shotTo('v4-phone-card.png')
      const phoneUrl = (await office()).remote.urls[0]
      if (phoneUrl !== undefined) {
        const local = phoneUrl.replace(/^http:\/\/[^:/]+/, 'http://127.0.0.1')
        const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p))
        if (edge !== undefined) {
          try {
            execFileSync(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=420,900',
              `--screenshot=${path.join(process.env.E2E_SHOT_DIR, 'v4-phone-page.png')}`, local], { timeout: 60000 })
          } catch (error) {
            console.error('phone page screenshot failed:', error.message)
          }
        }
      }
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
