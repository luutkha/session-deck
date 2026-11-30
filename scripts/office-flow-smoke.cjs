// L3 Office flow smoke with REAL Claude Code and/or Cursor Agent (costs plan tokens).
// Submits canned tasks and scores a rubric against officeState (ask-first, Reports, Jira go, no Dev on test-only).
//
// Prereqs: claude and/or cursor-agent on PATH; built app (`npx electron-vite build`).
// Run:
//   OFFICE_AGENTS=claude node scripts/office-flow-smoke.cjs
//   OFFICE_AGENTS=cursor node scripts/office-flow-smoke.cjs
//   OFFICE_AGENTS=claude,cursor node scripts/office-flow-smoke.cjs
//
// Optional: OFFICE_SMOKE_TIMEOUT_MS=600000  OFFICE_SMOKE_KEEP=1  (keep userData for inspection)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9492
const TIMEOUT_MS = Number(process.env.OFFICE_SMOKE_TIMEOUT_MS || 12 * 60 * 1000)
const AGENTS = String(process.env.OFFICE_AGENTS || 'claude,cursor')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

function which(cmd) {
  try {
    return execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' }).trim().split('\n')[0]
  } catch {
    return null
  }
}

function js(value) {
  return JSON.stringify(value)
}

async function main() {
  const t = makeChecker()
  const claudePath = which('claude')
  const cursorPath = which('cursor-agent')
  t.check('claude on PATH (needed for claude agent runs)', !!claudePath || !AGENTS.includes('claude'), claudePath || 'missing')
  t.check('cursor-agent on PATH (needed for cursor agent runs)', !!cursorPath || !AGENTS.includes('cursor'), cursorPath || 'missing')

  if (AGENTS.includes('claude') && !claudePath) {
    console.error('Skip: claude not installed')
  }
  if (AGENTS.includes('cursor') && !cursorPath) {
    console.error('Skip: cursor-agent not installed')
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-office-smoke-'))
  const userData = path.join(root, 'userdata')
  const reportDir = path.join(root, 'report')
  fs.mkdirSync(userData)
  fs.mkdirSync(reportDir)
  let app

  const rubric = {
    startedAt: new Date().toISOString(),
    agents: AGENTS,
    checks: []
  }

  try {
    // Real PATH — do not prepend fakes.
    app = await launchApp({ port: PORT, userData })
    await sleep(2000)
    const ev = (expression) => app.evaluate(expression)
    const click = async (expr, label) => {
      const point = await waitFor(
        () =>
          ev(`(() => { const n = ${expr}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`),
        15000,
        300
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
      await sleep(400)
    }

    await click(`document.querySelector('[data-mode="office"]')`, 'Office mode')
    t.check('Office screen visible', !!(await waitFor(() => ev(`!!document.querySelector('[data-office-view]')`), 15000, 300)))

    // Lean presets via settings when available; otherwise Start team as-is.
    try {
      const snap0 = await ev('window.api.officeState()')
      if (snap0?.settings) {
        await ev(`window.api.officeSetSettings({
          ...${js(snap0.settings)},
          templates: {
            ...( ${js(snap0.settings.templates || {})} ),
            tester: { ...( ${js(snap0.settings.templates?.tester || {})} ), agent: 'claude' },
            ba: { ...( ${js(snap0.settings.templates?.ba || {})} ), agent: 'claude' },
            pm: { ...( ${js(snap0.settings.templates?.pm || {})} ), agent: 'claude' },
            techlead: { ...( ${js(snap0.settings.templates?.techlead || {})} ), agent: 'claude' }
          }
        })`)
      }
    } catch (error) {
      console.warn('settings seed skipped:', error.message)
    }

    await click(
      `[...document.querySelectorAll('[data-office-view] button')].find((b) => b.innerText.trim() === 'Start team')`,
      'Start team'
    )
    const team = await waitFor(async () => {
      const snap = await ev('window.api.officeState()')
      const ready = snap.advisors?.filter((a) => a.session !== undefined) || []
      return ready.length >= 3 ? snap : null
    }, 120000, 1000)
    t.check('team started (≥3 advisers with sessions)', !!team, team ? `advisors=${team.advisors.length}` : 'timeout')
    // Give D101 auto-trust time to answer each Claude adviser before the first brief.
    await sleep(8000)

    // -------- Scenario 1: test-only smoke (Claude Tester) --------
    if (AGENTS.includes('claude') && claudePath) {
      const ticket = 'SHGHL-SMOKE1'
      let submitError = ''
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await ev(
            `window.api.officeSubmitTask(
              ${js('QA ' + ticket)},
              ${js(
                [
                  'Office flow smoke (Claude).',
                  'Do NOT hit staging, Jira, or Mongo.',
                  'As soon as you own this task, call office_test_report with verdict pass and summary:',
                  '"# QA SHGHL-SMOKE1: PASS\\n\\nSmoke only — no staging."',
                  'Then stop. The app will auto-ask Jira go; do not invent chat questions.'
                ].join('\n')
              )},
              null,
              ${js({ intent: 'test', ticketId: ticket })}
            )`
          )
          submitError = ''
          break
        } catch (error) {
          submitError = String(error.message || error)
          await sleep(4000)
        }
      }
      if (submitError) throw new Error(submitError)

      const outcome = await waitFor(async () => {
        const snap = await ev('window.api.officeState()')
        const task = snap.tasks.find((x) => x.ticketId === ticket || x.title.includes(ticket))
        if (!task) return null
        const jira = snap.questions.find((q) => q.task === task.id && /Jira/i.test(q.text || ''))
        const badChat = false
        if (task.developerSession) {
          return { fail: 'test-only opened a developer', task, jira }
        }
        if (task.report && jira) return { ok: true, task, jira }
        if (task.test?.verdict === 'pass' && task.report) return { ok: true, task, jira }
        return null
      }, TIMEOUT_MS, 2000)

      const pass = !!outcome?.ok
      t.check('Claude smoke: Tester filed report (and preferably Jira go)', pass, JSON.stringify(outcome && {
        status: outcome.task?.status,
        report: !!outcome.task?.report,
        test: outcome.task?.test?.verdict,
        jira: !!outcome.jira,
        owner: outcome.task?.ownerRole,
        fail: outcome.fail
      }))
      rubric.checks.push({ agent: 'claude', scenario: 'test-only-pass', pass, detail: outcome })

      if (outcome?.jira) {
        await ev(
          `window.api.officeAnswerQuestions([${js({ questionId: outcome.jira.id, selected: ['no'], text: '' })}])`
        )
      }
    }

    // -------- Scenario 2: BA gap with Claude BA --------
    if (AGENTS.includes('claude') && claudePath) {
      await ev(
        `window.api.officeSubmitTask(
          ${js('Vague improvement')},
          ${js(
            [
              'Office flow smoke for BA ask-first / Question hub.',
              'Make the product better. (Intentionally underspecified: no user, no success metric, no scope.)',
              'BA: do NOT ask in your session chat. If the task lacks goal/users/constraints, call office_raise_question.',
              'Tech Lead / PM: hand off or ask BA; do not invent answers.'
            ].join('\n')
          )},
          null,
          ${js({ intent: 'build' })}
        )`
      )

      const baOutcome = await waitFor(async () => {
        const snap = await ev('window.api.officeState()')
        const task = snap.tasks.find((x) => x.title === 'Vague improvement')
        if (!task) return null
        const qs = snap.questions.filter((q) => q.task === task.id && q.status === 'open')
        const fromBa = qs.filter((q) => q.askedBy === 'ba')
        const fromTl = qs.filter((q) => q.askedBy === 'techlead')
        if (fromBa.length > 0 || fromTl.length > 0 || task.status === 'pending-question') {
          return { ok: true, task, qs, fromBa: fromBa.length, fromTl: fromTl.length }
        }
        return null
      }, Math.min(TIMEOUT_MS, 8 * 60 * 1000), 3000)

      t.check(
        'Claude smoke: vague task raised Question hub (BA or TL)',
        !!baOutcome?.ok,
        JSON.stringify(baOutcome && { status: baOutcome.task?.status, fromBa: baOutcome.fromBa, fromTl: baOutcome.fromTl })
      )
      rubric.checks.push({ agent: 'claude', scenario: 'ba-gap', pass: !!baOutcome?.ok, detail: baOutcome })
    }

    // -------- Scenario 3: Cursor Tester --------
    if (AGENTS.includes('cursor') && cursorPath) {
      const snapBefore = await ev('window.api.officeState()')
      await ev(`window.api.officeSetSettings({
        ...${js(snapBefore.settings)},
        templates: {
          ...( ${js(snapBefore.settings.templates || {})} ),
          tester: { ...( ${js(snapBefore.settings.templates?.tester || {})} ), agent: 'cursor' }
        }
      })`)
      // Fresh tester so Cursor launch applies.
      try {
        await ev(`window.api.officeFreshAdvisor('tester')`)
      } catch (error) {
        console.warn('officeFreshAdvisor:', error.message)
      }
      await sleep(5000)

      const ticket = 'SHGHL-SMOKE-CU'
      await ev(
        `window.api.officeSubmitTask(
          ${js('QA ' + ticket)},
          ${js(
            [
              'Office flow smoke (Cursor Tester).',
              'Do NOT hit staging or Jira APIs.',
              'Immediately call office_test_report verdict pass with summary "# QA SHGHL-SMOKE-CU: PASS\\n\\nCursor smoke."',
              'Do not ask the person in chat.'
            ].join('\n')
          )},
          null,
          ${js({ intent: 'test', ticketId: ticket })}
        )`
      )

      const cu = await waitFor(async () => {
        const snap = await ev('window.api.officeState()')
        const task = snap.tasks.find((x) => x.ticketId === ticket || x.title.includes(ticket))
        if (!task) return null
        if (task.developerSession) return { fail: 'opened developer', task }
        if (task.report || task.test?.verdict === 'pass') return { ok: true, task }
        return null
      }, TIMEOUT_MS, 2000)

      t.check(
        'Cursor smoke: Tester filed pass/report',
        !!cu?.ok,
        JSON.stringify(cu && { status: cu.task?.status, report: !!cu.task?.report, test: cu.task?.test?.verdict, fail: cu.fail })
      )
      rubric.checks.push({ agent: 'cursor', scenario: 'test-only-pass', pass: !!cu?.ok, detail: cu })
    }

    // PTY scan: no "Decision for you" in office sessions (best-effort).
    const store = await ev('window.api.getStore()')
    let chatLeak = false
    for (const session of store.data.sessions.filter((s) => s.officeRole)) {
      try {
        const replay = await ev(`window.api.ptyReplay(${js(session.id)})`)
        const text = typeof replay === 'string' ? replay : String(replay?.data || '')
        if (/Decision for you/i.test(text) || /needs explicit go/i.test(text)) {
          chatLeak = true
          rubric.checks.push({ agent: session.agent || 'unknown', scenario: 'no-chat-ask', pass: false, session: session.officeRole })
        }
      } catch {
        /* replay may fail */
      }
    }
    t.check('no in-session Decision-for-you / needs-explicit-go in Office PTYs', !chatLeak)
  } catch (error) {
    console.error('FAILED:', error)
    t.check('suite ran to the end', false)
    rubric.error = String(error && error.stack ? error.stack : error)
  } finally {
    fs.writeFileSync(path.join(reportDir, 'rubric.json'), JSON.stringify(rubric, null, 2))
    console.log('Rubric written to', path.join(reportDir, 'rubric.json'))
    if (app) app.kill()
    if (process.env.OFFICE_SMOKE_KEEP === '1') {
      console.log('Keeping', root)
    } else {
      try {
        fs.rmSync(root, { recursive: true, force: true })
      } catch {
        /* temp */
      }
    }
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
