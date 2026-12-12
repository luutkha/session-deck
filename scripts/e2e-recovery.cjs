// E2E (D143): Office auto recovery in the built app.
//  1. Office setup has an "Auto recovery" section with five switches, every one on for a fresh profile; the old
//     "After a restart" section is gone (its switch is a row here).
//  2. Turning one switch off and saving writes only that switch to office/config.json, and Setup shows it again.
//  3. A stuck task card says when the watchdog tries next; a task the ladder left for the person says "needs you".
//  4. D144: three more switches; the header spend chip opens today's spend by role; work waiting behind a held task's
//     files gets a note on the first watchdog tick; an existing office keeps its models; a brand-new profile starts on Economy.
// Seeds office/tasks.json before launch; starts no agent CLI. Run: npx electron-vite build && node scripts/e2e-recovery.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const js = (value) => JSON.stringify(value)
const KEYS = [
  'autoContinueAfterRestart',
  'retryApiErrors',
  'hangCheck',
  'quietPmRound',
  'autoFreshAdvisers',
  'resumeDayBudget',
  'opencodeWindow',
  'questionReminders'
]
const NUDGE_MS = 5 * 60_000

function clockTime(at) {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

async function main() {
  const t = makeChecker()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-recovery-'))
  const userData = path.join(root, 'userdata')
  const officeDir = path.join(userData, 'office')
  fs.mkdirSync(officeDir, { recursive: true })
  const now = Date.now()
  const nudgedAt = now - 60_000
  // No last step and no adviser session: nothing is resent while the test runs, the cards only show the markers.
  const tasks = [
    {
      id: 'task-ladder',
      title: 'Ladder task',
      description: 'Waits on the BA.',
      status: 'in-progress',
      origin: 'user',
      ownerRole: 'ba',
      notes: [],
      createdAt: now,
      updatedAt: now,
      stuck: { role: 'ba', message: 'No progress for 6m; nudged the owner', at: nudgedAt, count: 1 }
    },
    {
      id: 'task-left',
      title: 'Left task',
      description: 'The ladder is done.',
      status: 'in-progress',
      origin: 'user',
      ownerRole: 'pm',
      notes: [],
      createdAt: now,
      updatedAt: now,
      stuck: { role: 'pm', message: 'No progress for 2h; slow check 3/3; left for the person', at: now, count: 6 }
    },
    // D144: work waiting for another task's files, where that task waits for the person's answers.
    {
      id: 'task-held',
      title: 'Held work',
      description: 'Waits for answers.',
      status: 'pending-question',
      heldFrom: 'in-progress',
      origin: 'user',
      developerSession: 'gone-dev',
      notes: [],
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'task-queued',
      title: 'Queued work',
      description: 'Waits for the same files.',
      status: 'assigned',
      origin: 'user',
      developerSession: 'gone-dev-2',
      scopeWait: ['task-held'],
      notes: [],
      createdAt: now,
      updatedAt: now
    }
  ]
  fs.writeFileSync(path.join(officeDir, 'tasks.json'), JSON.stringify({ version: 1, tasks }))
  let app
  try {
    app = await launchApp({ port: 9432, userData })
    const ev = (expr) => app.evaluate(expr)
    const click = async (expr, label) => {
      const point = await waitFor(
        () => ev(`(() => { const n = ${expr}; if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`),
        8000,
        200
      )
      if (!point) throw new Error('not found: ' + label)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await app.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 })
      }
      await sleep(400)
    }
    const escape = async () => {
      await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(350)
    }
    const closeDialogs = async () => {
      for (let i = 0; i < 4 && (await ev(`!!document.querySelector('[role="dialog"][data-state="open"]')`)); i++) await escape()
      await waitFor(() => ev(`document.querySelector('[role="dialog"]') ? null : true`), 5000, 100)
    }
    const openSetup = async () => {
      await closeDialogs()
      await click(`document.querySelector('[data-office-open-setup]')`, 'Setup button')
      return waitFor(() => ev(`document.querySelector('[data-office-setup-dialog][data-state="open"] [data-office-recovery]') ? true : null`), 8000, 200)
    }
    const switchStates = () =>
      ev(`Object.fromEntries(${js(KEYS)}.map((key) => [key, document.querySelector('[data-office-recovery-switch="' + key + '"]')?.getAttribute('data-state') ?? 'missing']))`)
    await sleep(1500)
    t.check('D144: an office that already has tasks is not given new settings', !fs.existsSync(path.join(officeDir, 'config.json')))

    await click(`document.querySelector('[data-mode="office"]')`, 'Office mode button')
    t.check('Office mode shows the Office screen', (await waitFor(() => ev(`document.querySelector('[data-office-view]') ? true : null`), 8000, 200)) === true)

    // ---------- 3. the stuck cards (checked first: nothing has been saved yet)
    const cards = await waitFor(
      () => ev(`(() => {
        const label = (id) => document.querySelector('[data-office-task="' + id + '"] [data-office-task-badge="stuck"]')?.innerText ?? null
        const ladder = label('task-ladder'); const left = label('task-left')
        return ladder && left ? { ladder, left } : null
      })()`),
      8000,
      250
    )
    const nextTry = `Stuck: ba (1) · next try ${clockTime(nudgedAt + NUDGE_MS)}`
    t.check('D143: a stuck card says when the watchdog tries next', cards?.ladder === nextTry, `${cards?.ladder} vs ${nextTry}`)
    t.check('D143: a task the ladder left for the person says "needs you"', cards?.left === 'Stuck: needs you', cards?.left)
    const views = (await ev('window.api.officeState()')).tasks
    t.check(
      'D143: the snapshot carries the next step time (none once the ladder is done)',
      views.find((v) => v.id === 'task-ladder')?.autoCheckAt === nudgedAt + NUDGE_MS && views.find((v) => v.id === 'task-left')?.autoCheckAt === undefined,
      js(views.map((v) => [v.id, v.autoCheckAt]))
    )

    // ---------- 4. the spend chip
    await click(`document.querySelector('[data-office-today-cost]')`, 'today spend chip')
    const spend = await waitFor(() => ev(`document.querySelector('[data-office-spend-popover]')?.innerText ?? null`), 5000, 200)
    t.check('D144: the spend chip opens today by role', /Today by role/.test(spend ?? '') && /No Office spend yet today/.test(spend ?? ''), spend)
    await escape()

    // ---------- 1. the Auto recovery section, all on
    t.check('the Setup dialog opens on the Auto recovery section', (await openSetup()) === true)
    const fresh = await switchStates()
    t.check('D143/D144: eight Auto recovery switches, every one on for a fresh profile', KEYS.every((key) => fresh[key] === 'checked'), js(fresh))
    t.check('D143: the old "After a restart" section is gone', await ev(`!document.querySelector('[data-office-restart]')`))
    const restartRow = await ev(`document.querySelector('[data-office-recovery]')?.innerText ?? ''`)
    t.check('D143: continuing after a restart is one of its rows', /Continue paused tasks by themselves after a restart/.test(restartRow))

    // ---------- 2. one switch off, saved, read back
    await click(`document.querySelector('[data-office-recovery-switch="hangCheck"]')`, 'hang check switch')
    const toggled = await switchStates()
    t.check('D143: the hang check switch turns off in the draft', toggled.hangCheck === 'unchecked', js(toggled))
    await waitFor(() => ev(`(() => { const b = document.querySelector('[data-office-setup-save]'); return b && !b.disabled ? true : null })()`), 8000, 200)
    await click(`document.querySelector('[data-office-setup-save]')`, 'Setup save')
    const saved = await waitFor(() => {
      try {
        const config = JSON.parse(fs.readFileSync(path.join(officeDir, 'config.json'), 'utf8'))
        return config.recovery !== undefined ? config.recovery : null
      } catch {
        return null
      }
    }, 8000, 250)
    t.check('D143: config.json keeps only the switch that was turned off', js(saved) === js({ hangCheck: false }), js(saved))
    const snapRecovery = (await ev('window.api.officeState()')).settings.recovery
    t.check('D143: the snapshot reads it back', js(snapRecovery) === js({ hangCheck: false }), js(snapRecovery))
    await closeDialogs()
    await openSetup()
    const reopened = await switchStates()
    t.check(
      'D143: Setup shows the saved state again (hang check off, the rest on)',
      reopened.hangCheck === 'unchecked' && KEYS.filter((key) => key !== 'hangCheck').every((key) => reopened[key] === 'checked'),
      js(reopened)
    )
    await closeDialogs()

    // ---------- 4. the first watchdog tick notes the work waiting behind the held task
    const waitNote = await waitFor(async () => {
      const view = (await ev('window.api.officeState()')).tasks.find((v) => v.id === 'task-queued')
      return view && view.notes.some((note) => /cannot move by itself/.test(note)) ? view.notes.find((note) => /cannot move/.test(note)) : null
    }, 90000, 1000)
    t.check('D144: work waiting behind a held task gets a note on the watchdog tick', /"Held work" cannot move by itself/.test(waitNote ?? ''), waitNote)
  } catch (error) {
    t.check('no unexpected error', false, error && error.stack ? error.stack : String(error))
  } finally {
    const failed = t.summary()
    if (app) app.kill()
    await sleep(800)
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {
      // A locked folder on Windows is left for the OS temp cleanup.
    }
    process.exitCode = failed > 0 ? 1 : 0
  }
  if (process.exitCode === 0) await freshProfile()
}

/** D144: a brand-new profile's office starts on Economy (the app starts the office at launch). */
async function freshProfile() {
  const t = makeChecker()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-recovery-fresh-'))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  try {
    app = await launchApp({ port: 9433, userData })
    const config = await waitFor(() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(userData, 'office', 'config.json'), 'utf8'))
      } catch {
        return null
      }
    }, 20000, 300)
    t.check(
      'D144: a new office starts on Economy (PM haiku, BA/SA/DBA sonnet, effort low)',
      config?.templates?.pm?.model === 'haiku' &&
        ['ba', 'sa', 'dba'].every((role) => config.templates[role]?.model === 'sonnet' && config.templates[role]?.effort === 'low'),
      js(config?.templates)
    )
    t.check('D144: and sonnet as the small-task model', config?.workflow?.smallTaskModel === 'sonnet', config?.workflow?.smallTaskModel)
  } catch (error) {
    t.check('no unexpected error (fresh profile)', false, error && error.stack ? error.stack : String(error))
  } finally {
    const failed = t.summary()
    if (app) app.kill()
    await sleep(800)
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch {
      // A locked folder on Windows is left for the OS temp cleanup.
    }
    process.exitCode = failed > 0 ? 1 : 0
  }
}

main()
