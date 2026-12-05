#!/usr/bin/env node
// D122 real-run script (Office v14, Wave 6): drives the BUILT SessionDeck app with REAL Claude Code sessions and checks
// the v14 flow end to end: a real PM compiles a flow, a real small task is copied a route/version, sized, developed,
// tested with command output, auto-landed into a scratch repo, metrics read; optionally a real OpenCode developer and a
// real GitHub sandbox PR with its CI checks.
//
// WHAT IT COSTS: real Claude Code plan tokens (start team + PM compile + a developer + a Tester, plus a second task with
// OFFICE_REAL_OPENCODE=1 and/or a third with OFFICE_REAL_GH_REPO). Budgets are capped at $2/task and $10/day as a guard.
// Run it only on purpose.
//
// PREREQUISITES:
//   - Claude Code signed in and `claude` on PATH (required).
//   - The built app: `npx electron-vite build`.
//   - `git` on PATH (required: the script makes a scratch repo in a temp folder).
//   - Optional: `opencode` on PATH for step 4; `gh`, signed in, for step 5.
//   - The real PATH is used (no fake agents); the user's ~/.claude and real repos are never touched.
//
// ENV:
//   OFFICE_REAL_TIMEOUT_MS=1200000       how long one wait may take (default 20 min, poll 5 s)
//   OFFICE_REAL_SMALL_MODEL=haiku        small-task model (default 'haiku')
//   OFFICE_REAL_OPENCODE=1               run step 4 with a real OpenCode developer
//   OFFICE_REAL_OPENCODE_MODEL=opencode-go/deepseek-v4.1-flash
//   OFFICE_REAL_GH_REPO=owner/name       run step 5 against a SANDBOX repo you name (never another repo)
//   OFFICE_REAL_KEEP=1                   keep the temp root (userData, scratch repo, report)
//
// RUN: node scripts/office-real-d122.cjs
//
// The script only writes <root>/report/office-real-d122.json and prints its path; it never changes any repo it did not
// create (except the sandbox clone for step 5, which it is allowed to push to).
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9493
const TIMEOUT_MS = Number(process.env.OFFICE_REAL_TIMEOUT_MS || 20 * 60 * 1000)
const POLL_MS = 5000
const SMALL_MODEL = String(process.env.OFFICE_REAL_SMALL_MODEL || 'haiku').trim()
const OPENCODE = process.env.OFFICE_REAL_OPENCODE === '1'
const OPENCODE_MODEL = String(process.env.OFFICE_REAL_OPENCODE_MODEL || 'opencode-go/deepseek-v4.1-flash').trim()
const GH_REPO = String(process.env.OFFICE_REAL_GH_REPO || '').trim()
const KEEP = process.env.OFFICE_REAL_KEEP === '1'

const FIX_TITLE = 'Fix: sum ignores a third argument'
const FIX_DESCRIPTION = [
  'In scratch-repo, make sum(a, b, c) add c when given (default 0).',
  'Add a test for sum(1, 2, 3) === 6.',
  'Keep it tiny.'
].join('\n')
const FLOW_PROMPT = 'bugs and small fixes: developer, then Tester, then land. features: developer, Tester, land.'
const MULTIPLY_TITLE = 'Add a multiply function with a test'
const PR_TITLE = 'Add a greeting helper with a test'

function which(command) {
  try {
    return execFileSync(process.platform === 'win32' ? 'where' : 'which', [command], { encoding: 'utf8' })
      .trim()
      .split(/\r?\n/)[0]
  } catch {
    return null
  }
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function js(value) {
  return JSON.stringify(value)
}

/** A tiny scratch repo (package.json test script, sum.js, test.js), one commit on main. Never the user's repo. */
function makeScratchRepo(root) {
  const dir = path.join(root, 'scratch-repo')
  fs.mkdirSync(dir, { recursive: true })
  git(root, 'init', '-q', '-b', 'main', dir)
  // The office's merge makes a merge commit, which needs a committer identity; not every machine has a global one.
  git(dir, 'config', 'user.email', 'office-real@example.com')
  git(dir, 'config', 'user.name', 'Office Real')
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'scratch-repo', private: true, version: '1.0.0', scripts: { test: 'node test.js' } }, null, 2) + '\n'
  )
  fs.writeFileSync(path.join(dir, 'sum.js'), 'module.exports = (a, b) => a + b\n')
  fs.writeFileSync(
    path.join(dir, 'test.js'),
    ["const assert = require('node:assert')", "const sum = require('./sum')", '', 'assert.strictEqual(sum(2, 3), 5)', "console.log('1 passed')", ''].join('\n')
  )
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

function findTask(snapshot, title) {
  const tasks = (snapshot && snapshot.tasks) || []
  const wanted = String(title).trim().toLowerCase()
  return tasks.find((task) => task.title === title) || tasks.find((task) => String(task.title).trim().toLowerCase() === wanted)
}

/**
 * The answer the script gives to an open question: risk/flow approvals get a yes (the flow must move on), everything
 * else gets its recommended option, the first option, or "Use your judgement", and is logged.
 */
function pickAnswer(question) {
  const context = String(question.context || '')
  if (context.startsWith('[risk approval]')) return { selected: ['yes'], text: '', why: 'risk approval -> yes' }
  if (context.startsWith('[flow approval]')) return { selected: ['yes'], text: '', why: 'flow approval -> yes' }
  if (question.kind === 'confirm') {
    const pick = question.recommended === 'no' ? 'no' : 'yes'
    return { selected: [pick], text: '', why: `confirm -> ${pick}` }
  }
  if (question.kind === 'single' || question.kind === 'multi') {
    if (typeof question.recommended === 'string' && question.recommended.length > 0) {
      return { selected: [question.recommended], text: '', why: 'recommended option' }
    }
    const first = (question.options || [])[0]
    if (first && typeof first.id === 'string') return { selected: [first.id], text: '', why: 'first option' }
  }
  return { selected: [], text: 'Use your judgement', why: "use your judgement" }
}

async function main() {
  const t = makeChecker()
  const rubric = {
    script: 'scripts/office-real-d122.cjs',
    wave: 'D122 (Office v14, Wave 6)',
    startedAt: new Date().toISOString(),
    env: {
      OFFICE_REAL_TIMEOUT_MS: TIMEOUT_MS,
      OFFICE_REAL_SMALL_MODEL: SMALL_MODEL,
      OFFICE_REAL_OPENCODE: OPENCODE,
      OFFICE_REAL_OPENCODE_MODEL: OPENCODE_MODEL,
      OFFICE_REAL_GH_REPO: GH_REPO || null,
      OFFICE_REAL_KEEP: KEEP
    },
    checks: [],
    milestones: [],
    questions: [],
    steps: [],
    warnings: []
  }

  /** A check that is printed and kept in the rubric (detail clipped so the JSON stays readable). */
  const check = (name, ok, detail = '') => {
    const passed = Boolean(ok)
    t.check(name, passed, detail)
    rubric.checks.push({ name, ok: passed, detail: String(detail).slice(0, 1500), at: new Date().toISOString() })
    return passed
  }
  const milestoneSeen = new Set()
  /** First time a task shows a state: keeps its timestamp (deduped per task + name). */
  const milestone = (taskTitle, name, detail = '') => {
    const key = `${taskTitle} :: ${name}`
    if (milestoneSeen.has(key)) return
    milestoneSeen.add(key)
    rubric.milestones.push({
      task: taskTitle,
      name,
      at: new Date().toISOString(),
      atMs: Date.now(),
      detail: String(detail).slice(0, 900)
    })
    console.log(`  milestone: ${taskTitle} -> ${name}${detail ? ' (' + String(detail).slice(0, 160) + ')' : ''}`)
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-office-real-d122-'))
  const userData = path.join(root, 'userdata')
  const reportDir = path.join(root, 'report')
  fs.mkdirSync(userData)
  fs.mkdirSync(reportDir)
  rubric.root = root
  rubric.reportPath = path.join(reportDir, 'office-real-d122.json')

  let app
  try {
    // -------- Tools (real PATH, no fakes) --------
    const claudePath = which('claude')
    const opencodePath = which('opencode')
    const ghPath = which('gh')
    const gitPath = which('git')
    rubric.tools = { claude: claudePath, opencode: opencodePath, gh: ghPath, git: gitPath }
    check('claude on PATH (required, real agent)', !!claudePath, claudePath || 'missing')
    check('git on PATH (required, the scratch repo)', !!gitPath, gitPath || 'missing')
    console.log(`optional tools: opencode=${opencodePath || 'missing'} gh=${ghPath || 'missing'}`)
    if (ghPath) {
      try {
        execFileSync('gh', ['auth', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        console.log('gh is signed in')
      } catch (error) {
        console.warn('gh auth status failed (step 5 will need a signed-in gh):', String((error && error.message) || error).slice(0, 200))
      }
    }
    if (!claudePath || !gitPath) throw new Error('claude and git are required; nothing was run')

    // -------- Scratch repo and the built app --------
    const scratchRepo = makeScratchRepo(root)
    rubric.scratchRepo = scratchRepo
    console.log('scratch repo:', scratchRepo)
    app = await launchApp({ port: PORT, userData })
    await sleep(2000)
    const ev = (expression) => app.evaluate(expression)
    const click = async (expr, label) => {
      const point = await waitFor(
        () =>
          ev(
            `(() => { const n = ${expr}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`
          ),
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

    // Worktrees go in this run's own temp folder, never in the person's real worktree root.
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`)
    await click(`document.querySelector('[data-mode="office"]')`, 'Office mode')
    check('Office screen visible', !!(await waitFor(() => ev(`!!document.querySelector('[data-office-view]')`), 15000, 300)))

    // -------- Repo + settings, then Start team (as office-flow-smoke does) --------
    const snapRepo = await ev(`window.api.officeAddRepo(${js(scratchRepo)})`)
    const scratchAbs = path.resolve(scratchRepo).toLowerCase()
    const officeRepo =
      (snapRepo.repos || []).find((repo) => repo.path && path.resolve(repo.path).toLowerCase() === scratchAbs) ||
      (snapRepo.repos || []).find((repo) => repo.name === 'scratch-repo')
    check('the scratch repo is an Office repo', !!officeRepo, JSON.stringify(snapRepo.repos || []).slice(0, 400))
    if (!officeRepo) throw new Error('the scratch repo could not be added to Office')

    const initial = snapRepo.settings
    const templates = { ...(initial.templates || {}) }
    for (const role of ['pm', 'ba', 'sa', 'techlead', 'dba', 'tester']) {
      templates[role] = { ...(templates[role] || {}), agent: 'claude' }
    }
    const baseWorkflow = {
      ...initial.workflow,
      autoFlow: true,
      testBeforeDone: true,
      reviewer: '',
      autoLand: true,
      landMode: 'merge',
      riskGate: true,
      reviewerRunsCode: true,
      smallTaskModel: SMALL_MODEL,
      smallTaskEffort: 'low',
      // The Tester must exist for testBeforeDone; the other advisers keep whatever the person had.
      disabledRoles: (initial.workflow.disabledRoles || []).filter((role) => role !== 'tester')
    }
    const baseSettings = {
      ...initial,
      templates,
      workflow: baseWorkflow,
      budget: { perTaskUsd: 2, perDayUsd: 10 },
      cleanupDevelopers: true
    }
    const snapSet = await ev(`window.api.officeSetSettings(${js(baseSettings)})`)
    check(
      'settings saved: advisers on claude, autoFlow/testBeforeDone/autoLand on, merge, budgets $2/$10',
      snapSet.settings.workflow.autoFlow === true &&
        snapSet.settings.workflow.testBeforeDone === true &&
        snapSet.settings.workflow.autoLand === true &&
        snapSet.settings.workflow.landMode === 'merge' &&
        snapSet.settings.workflow.reviewer === '' &&
        snapSet.settings.budget.perTaskUsd === 2 &&
        snapSet.settings.budget.perDayUsd === 10 &&
        ['pm', 'ba', 'sa', 'techlead', 'dba', 'tester'].every((role) => snapSet.settings.templates?.[role]?.agent === 'claude'),
      JSON.stringify({ workflow: snapSet.settings.workflow, budget: snapSet.settings.budget }).slice(0, 500)
    )
    rubric.settings = {
      model: snapSet.settings.model,
      developer: snapSet.settings.developer,
      workflow: snapSet.settings.workflow,
      budget: snapSet.settings.budget,
      repoIds: snapSet.settings.repoIds
    }

    await click(
      `[...document.querySelectorAll('[data-office-view] button')].find((b) => b.innerText.trim() === 'Start team')`,
      'Start team'
    )
    const team = await waitFor(async () => {
      const snap = await ev('window.api.officeState()')
      const ready = (snap.advisors || []).filter((advisor) => advisor.session !== undefined)
      return ready.length >= 3 ? snap : null
    }, 120000, 1000)
    check('team started (>=3 advisers with sessions)', !!team, team ? `advisors=${team.advisors.length}` : 'timeout')
    if (!team) throw new Error('the team did not start; the real PM compile needs it')
    // Give D101 auto-trust time to answer each Claude adviser before the first brief.
    await sleep(8000)

    // -------- Helpers that need the app --------
    const answerAttempts = new Map()
    const answeredIds = new Set()
    const answerOpenQuestions = async (snapshot) => {
      const open = (snapshot.questions || []).filter((question) => question.status === 'open' && !answeredIds.has(question.id))
      let answered = 0
      for (const question of open) {
        const answer = pickAnswer(question)
        const attempts = (answerAttempts.get(question.id) || 0) + 1
        answerAttempts.set(question.id, attempts)
        try {
          await ev(
            `window.api.officeAnswerQuestions(${js([{ questionId: question.id, selected: answer.selected, text: answer.text }])})`
          )
          answeredIds.add(question.id)
          answered += 1
          rubric.questions.push({
            id: question.id,
            task: question.task,
            askedBy: question.askedBy,
            kind: question.kind || 'text',
            text: String(question.text || '').slice(0, 400),
            context: String(question.context || '').slice(0, 300),
            answer: `${answer.selected.join(',')}${answer.text ? ' + ' + answer.text : ''}`,
            why: answer.why,
            at: new Date().toISOString()
          })
          console.log(`  answered question ${question.id} (${question.askedBy}) -> ${answer.selected.join(',') || answer.text} [${answer.why}]`)
        } catch (error) {
          const text = String((error && error.message) || error)
          if (attempts >= 3 || /answered|withdrawn|no open|not open/i.test(text)) {
            answeredIds.add(question.id)
            rubric.warnings.push(`could not answer question ${question.id}: ${text.slice(0, 200)}`)
          } else if (attempts === 1) {
            console.warn(`  could not answer question ${question.id} yet: ${text.slice(0, 200)}`)
          }
        }
      }
      return answered
    }

    // The Tech Lead usually splits the work: the developer, the Tester verdict and the land record are on a sub-task.
    const familyOf = (snap, task) => (task ? [task, ...(snap.tasks || []).filter((child) => child.parentId === task.id)] : [])
    const noteTask = (task) => {
      if (!task) return
      if (task.flowRoute !== undefined && task.flowRoute !== null) {
        milestone(task.title, 'flow route', `${task.flowRoute.id} (v${task.flowVersion ?? '?'})`)
      }
      if (task.flowVersion !== undefined) milestone(task.title, 'flow version', String(task.flowVersion))
      if (task.size !== undefined) milestone(task.title, 'PM size', task.size)
      if (task.developerSession !== undefined) milestone(task.title, 'developer session', task.developerSession)
      if (task.testerSession !== undefined) milestone(task.title, 'tester session', task.testerSession)
      if (task.test !== undefined) {
        milestone(task.title, 'test verdict', `${task.test.verdict} (${(task.test.commands || []).length} commands)`)
      }
      if (task.test && task.test.verdict === 'pass') milestone(task.title, 'test pass', String(task.test.summary || '').slice(0, 200))
      if (task.review !== undefined) milestone(task.title, 'review', task.review.verdict)
      if (task.risk !== undefined) milestone(task.title, 'risk check', task.risk.risky ? task.risk.reasons.join('; ') : 'not risky')
      if (task.landed !== undefined) milestone(task.title, 'landed', task.landed.message)
      if (task.status === 'done') milestone(task.title, 'done', 'status done')
      if (task.pr !== undefined) milestone(task.title, 'pull request', `${task.pr.url} (${task.pr.state}, checks ${task.pr.checks})`)
      if (task.pr !== undefined && task.pr.checks !== 'pending') milestone(task.title, 'PR checks', task.pr.checks)
    }

    /** Polls officeState every 5 s, answers open questions, records milestones, and returns when the predicate holds. */
    const waitForTask = async (title, predicate, timeoutMs) => {
      const deadline = Date.now() + timeoutMs
      let lastTask = null
      let lastSnap = null
      while (Date.now() <= deadline) {
        let snap
        try {
          snap = await ev('window.api.officeState()')
        } catch (error) {
          await sleep(POLL_MS)
          continue
        }
        lastSnap = snap
        const task = findTask(snap, title)
        const family = familyOf(snap, task)
        if (task) {
          lastTask = task
          for (const member of family) noteTask(member)
          for (const member of family) {
            const developer = (snap.developers || []).find((session) => session.taskId === member.id)
            if (developer && developer.agent) milestone(title, 'developer agent', developer.agent)
            if (developer && developer.config && developer.config.model) milestone(title, 'developer model', developer.config.model)
          }
        }
        const answered = await answerOpenQuestions(snap)
        if (answered > 0) {
          await sleep(1500)
          continue
        }
        if (task && predicate(task, family)) return { ok: true, task, family, snap }
        if (task && task.status === 'cancelled') return { ok: false, cancelled: true, task, family, snap }
        await sleep(POLL_MS)
      }
      return { ok: false, timeout: true, task: lastTask, family: lastSnap ? familyOf(lastSnap, lastTask) : [], snap: lastSnap }
    }

    const cleanupDevelopers = async () => {
      let closed = 0
      try {
        const snap = await ev('window.api.officeState()')
        const cleanable = (snap.developers || []).filter((developer) => developer.cleanable === true)
        for (const developer of cleanable) {
          try {
            await ev(`window.api.officeCleanupDeveloper(${js(developer.sessionId)})`)
            closed += 1
          } catch (error) {
            console.warn('  cleanup developer skipped:', String((error && error.message) || error).slice(0, 160))
          }
        }
      } catch (error) {
        console.warn('  developer cleanup skipped:', String((error && error.message) || error).slice(0, 160))
      }
      if (closed > 0) await sleep(1500)
      return closed
    }

    const submitTask = async (title, description, repoId, options = null) => {
      const expression = `window.api.officeSubmitTask(${js(title)}, ${js(description)}, ${js(repoId)}, ${js(options)}).then(() => ({ ok: true }), (error) => ({ ok: false, message: String((error && error.message) || error) }))`
      return await ev(expression)
    }

    // ======================================================================== Step 1: a real PM compiles the flow
    try {
      console.log('\nStep 1: a real PM compiles the flow')
      // The CDP evaluate call has a 5-minute deadline; a real PM may take longer, so the promise runs in the page and
      // the script polls its result.
      await ev(
        `(() => { window.__officeRealD122Compile = null; window.api.officeCompileFlow(${js(FLOW_PROMPT)}).then((plan) => { window.__officeRealD122Compile = { ok: true, plan } }, (error) => { window.__officeRealD122Compile = { ok: false, error: String((error && error.message) || error) } }); return true })()`
      )
      const compiled = await waitFor(() => ev('window.__officeRealD122Compile'), TIMEOUT_MS, POLL_MS)
      check('D122 real: the PM compiled a flow from the prompt', !!compiled && compiled.ok === true, compiled && compiled.ok ? 'plan returned' : JSON.stringify(compiled || null).slice(0, 500))
      const plan = compiled && compiled.ok ? compiled.plan : null
      const routes = plan && Array.isArray(plan.routes) ? plan.routes : []
      const developRoutes = routes.filter((route) => (route.steps || []).some((step) => step.kind === 'develop'))
      check(
        'D122 real: the compiled plan has >=1 route and a develop step',
        routes.length >= 1 && developRoutes.length >= 1,
        JSON.stringify(routes.map((route) => ({ id: route.id, steps: (route.steps || []).map((step) => step.kind) }))).slice(0, 500)
      )
      if (!plan || routes.length === 0) throw new Error('no usable plan came back from the PM')

      const settingsNow = (await ev('window.api.officeState()')).settings
      const saved = await ev(`window.api.officeSetSettings(${js({ ...settingsNow, flowPlan: plan })})`)
      const version = saved.settings.flowPlan ? saved.settings.flowPlan.version : undefined
      check('D122 real: saving the plan sets flowPlan.version >= 1', Number.isInteger(version) && version >= 1, `version=${version}`)
      rubric.flowPlan = {
        prompt: plan.prompt,
        defaultRouteId: plan.defaultRouteId,
        version,
        routes: routes.map((route) => ({ id: route.id, name: route.name, steps: (route.steps || []).map((step) => step.kind) }))
      }
    } catch (error) {
      check('Step 1 (PM compile) ran to the end', false, String((error && error.message) || error).slice(0, 500))
    }

    // ======================================================================== Step 2: a real small task
    try {
      console.log('\nStep 2: a real small task through the flow')
      const sent = await submitTask(FIX_TITLE, FIX_DESCRIPTION, officeRepo.id)
      check('D122 real: the fix task was submitted', sent.ok === true, sent.message || 'ok')
      if (sent.ok !== true) throw new Error(`submit failed: ${sent.message || 'unknown error'}`)
      const result = await waitForTask(FIX_TITLE, (task, family) => task.status === 'done' && family.some((member) => member.landed !== undefined), TIMEOUT_MS)
      const task = result.task
      const family = result.family || []
      const worker = family.find((member) => member.developerSession !== undefined)
      const tested = family.find((member) => member.test !== undefined)
      const landedMember = family.find((member) => member.landed !== undefined)
      rubric.steps.push({
        step: 2,
        title: FIX_TITLE,
        status: task ? task.status : 'not seen',
        timedOut: result.timeout === true,
        cancelled: result.cancelled === true
      })
      check(
        'D122 real: the task copied its flow route and version',
        !!(task && task.flowRoute && typeof task.flowVersion === 'number'),
        JSON.stringify({ route: task && task.flowRoute ? task.flowRoute.id : null, version: task ? task.flowVersion : null })
      )
      check('D122 real: the PM sized the task', !!(task && ['S', 'M', 'L'].includes(task.size)), `size=${task ? (task.size || 'none') : 'none'}`)
      if (!task || task.size !== 'S') rubric.warnings.push(`the PM size was ${task ? (task.size || 'unset') : 'unset'}; S was expected (warn only)`)
      check('D122 real: a developer session was assigned (task or sub-task)', !!worker, worker ? `${worker.title}: ${worker.developerSession}` : 'none')
      check(
        'D122 real: the Tester passed it (task or sub-task)',
        !!(tested && tested.test.verdict === 'pass'),
        JSON.stringify(tested ? tested.test : null).slice(0, 500)
      )
      const commands = tested && Array.isArray(tested.test.commands) ? tested.test.commands : []
      if (commands.length > 0) {
        check(
          'D122 real: the pass rests on command output',
          commands.some((command) => typeof command.output === 'string' && command.output.trim().length > 0),
          JSON.stringify(commands).slice(0, 700)
        )
      } else {
        rubric.warnings.push('the task view exposed no test commands; only the verdict was checked')
      }
      check('D122 real: the task is done', !!(task && task.status === 'done'), task ? task.status : 'not seen')
      check('D122 real: the work landed (task or sub-task)', !!landedMember, landedMember ? landedMember.landed.message : 'not landed')
      // Read the file the person would see after the merge (and cross-check the main branch itself).
      let mainSumDisk = ''
      try {
        mainSumDisk = fs.readFileSync(path.join(scratchRepo, 'sum.js'), 'utf8')
      } catch (error) {
        mainSumDisk = ''
      }
      let mainSumGit = ''
      try {
        mainSumGit = git(scratchRepo, 'show', 'main:sum.js')
      } catch (error) {
        mainSumGit = ''
      }
      const sumHasThirdArg = /,\s*c\b/.test(mainSumDisk) || /,\s*c\b/.test(mainSumGit)
      check(
        'D122 real: the scratch repo main now handles a third argument',
        sumHasThirdArg,
        `disk: ${mainSumDisk.replace(/\s+/g, ' ').slice(0, 160)} | main: ${mainSumGit.replace(/\s+/g, ' ').slice(0, 160)}`
      )
      rubric.steps[rubric.steps.length - 1].sumJsAfterLand = { disk: mainSumDisk, main: mainSumGit }
    } catch (error) {
      check('Step 2 (real small task) ran to the end', false, String((error && error.message) || error).slice(0, 500))
    }

    // ======================================================================== Step 3: metrics
    try {
      console.log('\nStep 3: Office metrics')
      const metrics = await ev('window.api.officeMetrics(1)')
      rubric.metrics = metrics
      console.log('officeMetrics(1):', JSON.stringify(metrics))
      check('D122 real: officeMetrics(1) has tasksDone >= 1', !!metrics && metrics.days === 1 && metrics.tasksDone >= 1, JSON.stringify(metrics).slice(0, 500))
    } catch (error) {
      check('Step 3 (metrics) ran to the end', false, String((error && error.message) || error).slice(0, 500))
    }

    // ======================================================================== Step 4: a real OpenCode developer (opt-in)
    if (OPENCODE && opencodePath) {
      try {
        console.log('\nStep 4: a real OpenCode developer')
        const closed = await cleanupDevelopers()
        console.log(`  cleaned up ${closed} finished developer(s) so the task gets a fresh one`)
        const settingsNow = (await ev('window.api.officeState()')).settings
        // A PM-sized S task would otherwise hand the Claude small-task model to OpenCode; clear it for this step.
        await ev(
          `window.api.officeSetSettings(${js({
            ...settingsNow,
            developer: { ...settingsNow.developer, agent: 'opencode', model: OPENCODE_MODEL },
            workflow: { ...settingsNow.workflow, smallTaskModel: '', smallTaskEffort: '' }
          })})`
        )
        rubric.warnings.push('step 4 cleared workflow.smallTaskModel/smallTaskEffort so an S task does not pass a Claude model name to OpenCode')
        const sent = await submitTask(
          MULTIPLY_TITLE,
          ['Add multiply(a, b) in a new file, with a test for 2 * 3 === 6.', 'Keep it tiny.'].join('\n'),
          officeRepo.id
        )
        check('OpenCode real: the second task was submitted', sent.ok === true, sent.message || 'ok')
        if (sent.ok !== true) throw new Error(`submit failed: ${sent.message || 'unknown error'}`)
        const result = await waitForTask(MULTIPLY_TITLE, (task, family) => task.status === 'done' && family.some((member) => member.landed !== undefined), TIMEOUT_MS)
        const task = result.task
        const landedMember = (result.family || []).find((member) => member.landed !== undefined)
        rubric.steps.push({
          step: 4,
          agent: 'opencode',
          model: OPENCODE_MODEL,
          title: MULTIPLY_TITLE,
          status: task ? task.status : 'not seen',
          timedOut: result.timeout === true,
          cancelled: result.cancelled === true
        })
        const agentSeen = rubric.milestones.find((entry) => entry.task === MULTIPLY_TITLE && entry.name === 'developer agent')
        check('OpenCode real: the developer session ran on opencode', !!agentSeen && agentSeen.detail === 'opencode', agentSeen ? agentSeen.detail : 'no developer session was seen')
        check('OpenCode real: the task is done', !!(task && task.status === 'done'), task ? task.status : 'not seen')
        check('OpenCode real: the work landed (task or sub-task)', !!landedMember, landedMember ? landedMember.landed.message : 'not landed')
        try {
          const multiplyDiff = git(scratchRepo, 'grep', '-i', 'multiply', 'main')
          rubric.steps[rubric.steps.length - 1].mainHasMultiply = true
          console.log('  main mentions multiply:', multiplyDiff.split(/\r?\n/)[0])
        } catch {
          rubric.steps[rubric.steps.length - 1].mainHasMultiply = false
          rubric.warnings.push('main did not mention multiply after the OpenCode task (not a required check)')
        }
      } catch (error) {
        check('Step 4 (OpenCode developer) ran to the end', false, String((error && error.message) || error).slice(0, 500))
      }
    } else {
      console.log(`\nStep 4 skipped: ${OPENCODE ? 'opencode is not on PATH' : 'set OFFICE_REAL_OPENCODE=1 to run it'}`)
      rubric.steps.push({ step: 4, skipped: true, reason: OPENCODE ? 'opencode is not on PATH' : 'OFFICE_REAL_OPENCODE is not 1' })
    }

    // ======================================================================== Step 5: a real sandbox PR + CI poll (opt-in)
    if (GH_REPO && ghPath) {
      try {
        console.log(`\nStep 5: a real GitHub PR in the sandbox repo ${GH_REPO}`)
        const closeGh = await cleanupDevelopers()
        console.log(`  cleaned up ${closeGh} finished developer(s)`)
        const dirName = 'gh-' + GH_REPO.replace(/[^A-Za-z0-9._-]+/g, '-').toLowerCase()
        const ghDir = path.join(root, dirName)
        let cloneNote = ''
        try {
          execFileSync('gh', ['repo', 'clone', GH_REPO, ghDir], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        } catch (error) {
          cloneNote = `gh repo clone failed: ${String((error && error.message) || error).slice(0, 200)}`
          try {
            execFileSync('git', ['clone', `https://github.com/${GH_REPO}.git`, ghDir], {
              cwd: root,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe']
            })
            cloneNote = ''
          } catch (cloneError) {
            cloneNote += ` | git clone failed: ${String((cloneError && cloneError.message) || cloneError).slice(0, 200)}`
          }
        }
        check('GitHub real: the sandbox repo cloned', !cloneNote && fs.existsSync(ghDir), cloneNote || ghDir)
        if (fs.existsSync(ghDir)) {
          try {
            git(ghDir, 'config', 'user.email', 'office-real@example.com')
            git(ghDir, 'config', 'user.name', 'Office Real')
          } catch (error) {
            console.warn('  clone identity not set:', String((error && error.message) || error).slice(0, 160))
          }
          let branch = 'unknown'
          try {
            branch = git(ghDir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
          } catch {
            /* recorded as unknown */
          }
          rubric.steps.push({ step: 5, ran: true, repo: GH_REPO, clone: ghDir, baseBranch: branch })
          const snapGh = await ev(`window.api.officeAddRepo(${js(ghDir)})`)
          const ghAbs = path.resolve(ghDir).toLowerCase()
          const ghOfficeRepo =
            (snapGh.repos || []).find((repo) => repo.path && path.resolve(repo.path).toLowerCase() === ghAbs) ||
            (snapGh.repos || []).find((repo) => repo.name === path.basename(ghDir))
          check('GitHub real: the clone is an Office repo', !!ghOfficeRepo, JSON.stringify(snapGh.repos || []).slice(0, 400))
          if (ghOfficeRepo) {
            const settingsNow = (await ev('window.api.officeState()')).settings
            await ev(
              `window.api.officeSetSettings(${js({
                ...settingsNow,
                // Step 5 needs a Claude developer again, and the PR land mode.
                developer: { ...settingsNow.developer, agent: 'claude', model: initial.developer.model },
                workflow: {
                  ...settingsNow.workflow,
                  landMode: 'pr',
                  autoLand: true,
                  smallTaskModel: SMALL_MODEL,
                  smallTaskEffort: 'low'
                }
              })})`
            )
            const sent = await submitTask(
              PR_TITLE,
              ['Add greet(name) returning "Hello, <name>" in a new file, with a test.', 'Keep it tiny.'].join('\n'),
              ghOfficeRepo.id
            )
            check('GitHub real: the PR task was submitted', sent.ok === true, sent.message || 'ok')
            if (sent.ok !== true) throw new Error(`submit failed: ${sent.message || 'unknown error'}`)
            const opened = await waitForTask(PR_TITLE, (task) => task.pr !== undefined, TIMEOUT_MS)
            const openedPr = opened.task && opened.task.pr ? opened.task.pr : null
            check('GitHub real: a pull request was opened', !!(openedPr && openedPr.url), openedPr ? JSON.stringify(openedPr).slice(0, 400) : 'no PR')
            const settled = opened.ok
              ? await waitForTask(PR_TITLE, (task) => task.pr !== undefined && task.pr.checks !== 'pending', TIMEOUT_MS)
              : { ok: false, timeout: true, task: opened.task }
            const prTask = settled.task || opened.task
            const pr = prTask && prTask.pr ? prTask.pr : openedPr
            if (!settled.ok && pr) rubric.warnings.push(`the PR checks stayed '${pr.checks}' until the timeout`)
            rubric.steps[rubric.steps.length - 1].pr = pr
            rubric.steps[rubric.steps.length - 1].checksSettled = settled.ok === true
            check('GitHub real: the PR URL is readable', !!(pr && typeof pr.url === 'string' && pr.url.length > 0), pr ? pr.url : 'none')
            console.log(`  PR checks: ${pr ? pr.checks : 'unknown'}`)
          }
        }
      } catch (error) {
        check('Step 5 (GitHub PR) ran to the end', false, String((error && error.message) || error).slice(0, 500))
      }
    } else {
      const reason = GH_REPO ? 'gh is not on PATH' : 'set OFFICE_REAL_GH_REPO to a sandbox repo'
      console.log(`\nStep 5 skipped: ${reason}`)
      rubric.steps.push({ step: 5, skipped: true, reason })
    }

    // -------- Costs from the final snapshot --------
    try {
      const finalSnap = await ev('window.api.officeState()')
      rubric.costs = {
        todayCostUsd: finalSnap.todayCostUsd,
        tasks: (finalSnap.tasks || []).map((task) => ({
          title: task.title,
          status: task.status,
          costUsd: task.costUsd,
          size: task.size,
          flowRoute: task.flowRoute ? task.flowRoute.id : undefined,
          flowVersion: task.flowVersion,
          landed: task.landed !== undefined,
          pr: task.pr ? task.pr.url : undefined
        }))
      }
      console.log('costs:', JSON.stringify(rubric.costs))
    } catch (error) {
      rubric.warnings.push(`could not read the final snapshot: ${String((error && error.message) || error).slice(0, 200)}`)
    }
  } catch (error) {
    console.error('FAILED:', error)
    rubric.error = String(error && error.stack ? error.stack : error)
    check('suite ran to the end', false, String((error && error.message) || error).slice(0, 500))
  } finally {
    rubric.finishedAt = new Date().toISOString()
    rubric.durationMs = Date.parse(rubric.finishedAt) - Date.parse(rubric.startedAt)
    try {
      fs.writeFileSync(rubric.reportPath, JSON.stringify(rubric, null, 2))
      console.log('\nRubric written to', rubric.reportPath)
    } catch (error) {
      console.error('could not write the rubric:', error)
    }
    if (app) app.kill()
    await sleep(1000)
    if (KEEP) {
      console.log('Keeping', root)
    } else {
      try {
        fs.rmSync(root, { recursive: true, force: true })
      } catch {
        /* temp folder */
      }
    }
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
