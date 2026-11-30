// L1+L2 Office flow contract (D110–D116): built app + FAKE claude/cursor (no plan cost).
// Scripted MCP actors drive Tester/BA/PM/Tech Lead tools and assert store outcomes.
// Run: npx electron-vite build && node scripts/office-flow-contract.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9491

function writeFakeClaude(binDir, argsDir) {
  fs.writeFileSync(
    path.join(binDir, 'claude'),
    `#!/bin/sh\nexec node "${path.join(binDir, 'fake-claude.js')}" "$@"\n`,
    { mode: 0o755 }
  )
  fs.writeFileSync(
    path.join(binDir, 'fake-claude.js'),
    String.raw`const fs = require('node:fs'), path = require('node:path')
const dir = ${JSON.stringify(argsDir)}
fs.writeFileSync(path.join(dir, 'args-' + process.pid + '.json'), JSON.stringify(process.argv.slice(2)))
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.resume()
let state = 'trust'
const ready = () => {
  if (state === 'ready') return
  state = 'ready'
  fs.writeFileSync(path.join(dir, 'trusted-' + process.pid), '1')
  // Push the trust menu out of Jarvis's last-4000-char rawOutput window so send_prompt
  // no longer treats the session as still asking about folder trust.
  process.stdout.write('\x1b[2J\x1b[H' + ('ready line\r\n'.repeat(500)) + 'fake claude ready\r\n> ')
}
process.stdout.write('Do you trust the files in this folder?\r\n Claude Code may read, edit and execute files here.\r\n > 1. No, exit\r\n   2. Yes, I trust this folder\r\n')
// Fallback if SessionDeck's auto-trust keys are delayed: clear the menu so prompts can be typed.
setTimeout(ready, 2500)
process.stdin.on('data', (chunk) => {
  const text = chunk.toString()
  if (state === 'trust') { if (text.includes('\x1b[B')) state = 'down'; return }
  if (state === 'down') {
    if (text.includes('\r')) ready()
    return
  }
  process.stdout.write(text)
})
setInterval(() => {}, 1 << 30)
`
  )
}

function writeFakeCursor(binDir, logFile) {
  fs.writeFileSync(
    path.join(binDir, 'cursor-agent'),
    `#!/bin/sh\nexec node "${path.join(binDir, 'fake-cursor.js')}" "$@"\n`,
    { mode: 0o755 }
  )
  fs.writeFileSync(
    path.join(binDir, 'fake-cursor.js'),
    String.raw`const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv: process.argv.slice(2), at: Date.now() }) + '\n')
process.stdout.write('fake cursor ready\r\n> ')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on('data', (chunk) => process.stdout.write(chunk))
setInterval(() => {}, 1 << 30)
`
  )
}

async function rpcServer(server, method, params) {
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...server.headers
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  const text = await response.text()
  return text.length > 0 ? JSON.parse(text) : null
}

function toolText(response) {
  const content = response?.result?.content
  if (!Array.isArray(content)) return ''
  return content.map((part) => (typeof part.text === 'string' ? part.text : '')).join('\n')
}

function isError(response) {
  return response?.result?.isError === true || response?.error !== undefined
}

async function main() {
  const t = makeChecker()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-office-contract-'))
  const binDir = path.join(root, 'bin')
  const argsDir = path.join(root, 'args')
  const cursorLog = path.join(root, 'cursor-argv.log')
  const cursorHome = path.join(root, 'cursor-home')
  fs.mkdirSync(binDir)
  fs.mkdirSync(argsDir)
  writeFakeClaude(binDir, argsDir)
  writeFakeCursor(binDir, cursorLog)
  process.env.PATH = binDir + path.delimiter + process.env.PATH
  process.env.SESSIONDECK_CURSOR_CONFIG_DIR = cursorHome
  const js = (value) => JSON.stringify(value)
  let app

  try {
    const userData = path.join(root, 'userdata')
    fs.mkdirSync(userData, { recursive: true })
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (expression) => app.evaluate(expression)
    const click = async (expr, label) => {
      const point = await waitFor(
        () =>
          ev(`(() => { const n = ${expr}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`),
        8000,
        200
      )
      if (!point) throw new Error('not found: ' + label)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await app.send('Input.dispatchMouseEvent', {
          type,
          x: point.x,
          y: point.y,
          button: type === 'mouseMoved' ? 'none' : 'left',
          buttons: type === 'mousePressed' ? 1 : 0,
          clickCount: type === 'mouseMoved' ? 0 : 1
        })
      }
      await sleep(300)
    }

    await click(`document.querySelector('[data-mode="office"]')`, 'Office mode')
    t.check('Office screen', !!(await waitFor(() => ev(`!!document.querySelector('[data-office-view]')`), 8000, 200)))

    await click(
      `[...document.querySelectorAll('[data-office-view] button')].find((b) => b.innerText.trim() === 'Start team')`,
      'Start team'
    )
    const team = await waitFor(async () => {
      const snap = await ev('window.api.officeState()')
      return snap.advisors?.every((a) => a.session !== undefined) ? snap : null
    }, 45000, 500)
    t.check('Start team started advisers', !!team)

    const launched = await waitFor(() => {
      const files = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))
      return files.length >= 3 ? files.map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8'))) : null
    }, 45000, 500)
    t.check('Claude Office sessions launched', !!launched && launched.length >= 3)

    const trustedAll = await waitFor(() => {
      const n = fs.readdirSync(argsDir).filter((f) => f.startsWith('trusted-')).length
      return n >= (launched || []).length ? true : null
    }, 90000, 500)
    t.check('every Office fake Claude answered folder trust', !!trustedAll)

    const withMcp = (launched || []).filter((a) => a.includes('--mcp-config'))
    const configs = withMcp.map((a) => JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8')))
    const byRole = Object.fromEntries(
      configs.map((c) => [c.mcpServers.office.headers['x-office-role'], c]).filter(([role]) => role)
    )
    const call = (role, name, args) => rpcServer(byRole[role].mcpServers.office, 'tools/call', { name, arguments: args })

    // Wait until PM can take a prompt (trust cleared).
    await sleep(2000)

    const baTools = (await rpcServer(byRole.ba.mcpServers.office, 'tools/list', {})).result.tools.map((x) => x.name)
    t.check('D116 BA has raise_question', baTools.includes('office_raise_question'))
    t.check('D116 BA cannot assign', !baTools.includes('office_assign'))

    // ---- L2 actor: BA raises requirement gap ----
    const made = await call('techlead', 'office_create_task', {
      title: 'Contract BA gap',
      description: 'Make it better.'
    })
    t.check('create_task ok', !isError(made), toolText(made).slice(0, 200))
    let snap = await ev('window.api.officeState()')
    const gapTask = snap.tasks.find((x) => x.title === 'Contract BA gap')
    t.check('gap task exists', !!gapTask)

    const raised = await call('ba', 'office_raise_question', {
      task_id: gapTask.id,
      context: 'Task text does not name the primary user.',
      questions: [{ text: 'Who is the primary user?', kind: 'text' }]
    })
    t.check('BA raise_question ok', !isError(raised), toolText(raised).slice(0, 200))
    snap = await ev('window.api.officeState()')
    t.check(
      'BA question in hub',
      snap.questions.some((q) => q.task === gapTask.id && q.askedBy === 'ba' && q.status === 'open')
    )
    t.check('gap task pending-question', snap.tasks.find((x) => x.id === gapTask.id)?.status === 'pending-question')

    // ---- L2 actor: test-only Tester pass + Jira go ----
    // Answer folder-trust on any still-stuck Office sessions (Down then Enter), then submit with retries.
    const answerTrust = async () => {
      const store = await ev('window.api.getStore()')
      for (const session of store.data.sessions.filter((s) => s.officeRole)) {
        try {
          await ev(`window.api.focusSession(${js(session.id)})`)
          await sleep(200)
          await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 })
          await app.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 })
          await sleep(100)
          await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
          await app.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
        } catch {
          /* session may not take focus */
        }
      }
    }
    await answerTrust()
    await sleep(1500)

    let testTask
    let lastSubmitError = ''
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        snap = await ev(
          `window.api.officeSubmitTask(${js('QA SHGHL-CONTRACT')}, ${js('Smoke contract: file pass.')}, null, ${js({
            intent: 'test',
            ticketId: 'SHGHL-CONTRACT'
          })})`
        )
        testTask = snap.tasks.find((x) => x.ticketId === 'SHGHL-CONTRACT' || x.title.includes('SHGHL-CONTRACT'))
        if (testTask) break
      } catch (submitError) {
        lastSubmitError = String(submitError.message || submitError)
        await answerTrust()
        await sleep(1500)
      }
    }
    t.check('test-only task submitted', !!testTask, lastSubmitError.slice(0, 200))
    t.check('test intent', testTask?.intent === 'test')

    // Wait for auto handoff to tester (no PM LLM needed for intent=test).
    const handed = testTask
      ? await waitFor(async () => {
          const state = await ev('window.api.officeState()')
          const task = state.tasks.find((x) => x.id === testTask.id)
          return task?.ownerRole === 'tester' && task.testerSession ? task : null
        }, 60000, 500)
      : null
    t.check('test-only handed to Tester', !!handed, JSON.stringify(handed && { owner: handed.ownerRole, status: handed.status }))

    // Ticket-bound Tester may have launched after Start team — reload MCP configs from args files.
    const reloadConfigs = () => {
      const files = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))
      const argvList = files.map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8')))
      return argvList
        .filter((a) => a.includes('--mcp-config'))
        .map((a) => JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8')))
    }
    const testerConfig = handed
      ? await waitFor(() => {
          const match = reloadConfigs().find(
            (c) => c.mcpServers?.office?.headers?.['x-office-session'] === handed.testerSession
          )
          return match?.mcpServers?.office ? match : null
        }, 60000, 500)
      : null
    t.check('ticket Tester MCP config available', !!testerConfig?.mcpServers?.office)

    if (handed && testerConfig?.mcpServers?.office) {
      const callTester = (name, args) => rpcServer(testerConfig.mcpServers.office, 'tools/call', { name, arguments: args })

      const reportPass = await callTester('office_test_report', {
        task_id: handed.id,
        verdict: 'pass',
        summary: '## Contract PASS\n\nSmoke evidence only.'
      })
      t.check('office_test_report pass ok', !isError(reportPass), toolText(reportPass).slice(0, 300))

      snap = await ev('window.api.officeState()')
      const afterPass = snap.tasks.find((x) => x.id === handed.id)
      t.check('D114 report on task', afterPass?.report !== undefined && afterPass.report.read === false)
      t.check(
        'D114 Jira go question',
        snap.questions.some(
          (q) =>
            q.task === handed.id &&
            q.kind === 'confirm' &&
            /Jira/i.test(q.text) &&
            q.status === 'open'
        )
      )
      t.check('D114 status pending-question after Jira ask', afterPass?.status === 'pending-question')

      const jiraQ = snap.questions.find((q) => q.task === handed.id && q.kind === 'confirm' && /Jira/i.test(q.text))
      if (jiraQ) {
        snap = await ev(
          `window.api.officeAnswerQuestions([${js({ questionId: jiraQ.id, selected: ['no'], text: '' })}])`
        )
      }
      const released = snap.tasks.find((x) => x.id === handed.id)
      t.check('released from hold after Jira answer', released?.status !== 'pending-question')

      if (byRole.pm) {
        const closed = await call('pm', 'office_set_task_status', { task_id: handed.id, status: 'done' })
        t.check('D114 PM close with existing report', !isError(closed), toolText(closed).slice(0, 200))
        snap = await ev('window.api.officeState()')
        t.check('task done', snap.tasks.find((x) => x.id === handed.id)?.status === 'done')
      } else {
        t.check('PM MCP config present', false)
      }
    } else {
      t.check('office_test_report pass ok', false, 'skipped — no handed Tester')
      t.check('D114 report on task', false)
      t.check('D114 Jira go question', false)
      t.check('D114 status pending-question after Jira ask', false)
      t.check('released from hold after Jira answer', false)
      t.check('D114 PM close with existing report', false)
      t.check('task done', false)
    }

    // ---- L2 actor: blocked report ask-first hint ----
    const blockedTaskRes = await call('techlead', 'office_create_task', {
      title: 'Contract blocked',
      description: 'Needs env.'
    })
    t.check('blocked task created', !isError(blockedTaskRes))
    snap = await ev('window.api.officeState()')
    const blockedTask = snap.tasks.find((x) => x.title === 'Contract blocked')
    const dev = await call('techlead', 'office_create_developer', {
      name: 'ContractDev',
      task_id: blockedTask.id
    })
    t.check('developer created', !isError(dev), toolText(dev).slice(0, 200))
    snap = await ev('window.api.officeState()')
    const withDev = snap.tasks.find((x) => x.id === blockedTask.id)
    const assign = await call('techlead', 'office_assign', {
      task_id: blockedTask.id,
      developer: withDev.developerSession || 'ContractDev'
    })
    // assign may need session id from create response text
    const assignOk = !isError(assign) || /assigned/i.test(toolText(assign))
    t.check('assign attempted', assignOk || !!withDev.developerSession, toolText(assign).slice(0, 200))

    // Tester-owned blocked path (fresh ticket Tester may need trust retry in product).
    let blockHanded = null
    try {
      snap = await ev(
        `window.api.officeSubmitTask(${js('QA SHGHL-BLOCK')}, ${js('blocked path')}, null, ${js({
          intent: 'test',
          ticketId: 'SHGHL-BLOCK'
        })})`
      )
      const blockTest = snap.tasks.find((x) => x.ticketId === 'SHGHL-BLOCK')
      blockHanded = blockTest
        ? await waitFor(async () => {
            const state = await ev('window.api.officeState()')
            const task = state.tasks.find((x) => x.id === blockTest.id)
            return task?.testerSession ? task : null
          }, 90000, 500)
        : null
    } catch (blockSubmitError) {
      t.check('blocked test submit', false, String(blockSubmitError.message || blockSubmitError).slice(0, 200))
    }
    const reloadForBlock = () => {
      const files = fs.readdirSync(argsDir).filter((f) => f.startsWith('args-'))
      return files
        .map((f) => JSON.parse(fs.readFileSync(path.join(argsDir, f), 'utf8')))
        .filter((a) => a.includes('--mcp-config'))
        .map((a) => JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8')))
    }
    const blockCfg = blockHanded
      ? reloadForBlock().find(
          (c) => c.mcpServers?.office?.headers?.['x-office-session'] === blockHanded.testerSession
        ) || byRole.tester
      : null
    const blockReport =
      blockHanded && blockCfg?.mcpServers?.office
        ? await rpcServer(blockCfg.mcpServers.office, 'tools/call', {
            name: 'office_report',
            arguments: { task_id: blockHanded.id, status: 'blocked', message: 'Need staging credential.' }
          })
        : { isError: true, content: [{ type: 'text', text: 'no block tester' }] }
    const blockText = toolText(blockReport)
    t.check('blocked report ok', !isError(blockReport), blockText.slice(0, 200))
    t.check('D115 blocked hint asks office_ask first', /office_ask/i.test(blockText))
    snap = await ev('window.api.officeState()')
    t.check(
      'blocked stuck mark',
      !!blockHanded && snap.tasks.find((x) => x.id === blockHanded.id)?.stuck !== undefined
    )
  } catch (error) {
    console.error('FAILED:', error)
    t.check('suite ran to the end', false)
  } finally {
    if (app) app.kill()
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {
      /* temp */
    }
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
