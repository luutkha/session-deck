// E2E (D142): the comfort round in the built app.
//  1. New session: quick form (More options folded, remembered), Recent folders, why Create is disabled.
//  2. Code mode empty screen: "Add repository" with no repo, "New worktree" once one exists.
//  3. Keyboard shortcuts sheet: Ctrl+/ opens it, the filter narrows it, Esc closes it; the palette item exists.
//  4. Settings search: rows across sections filter, the nav marks the sections, no-match text, Esc clears.
//  5. Plain wording: the usage status line and the empty-screen shortcuts hint.
// Uses shell sessions only (no agent CLI is started). Run: npx electron-vite build && node scripts/e2e-comfort.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, APP_MOD } = require('./e2e-lib.cjs')

const js = (value) => JSON.stringify(value)

async function main() {
  const t = makeChecker()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-comfort-'))
  const projA = path.join(root, 'alpha-project')
  const projB = path.join(root, 'beta-project')
  const repo = path.join(root, 'gamma-repo')
  for (const dir of [projA, projB, repo, path.join(root, 'userdata')]) fs.mkdirSync(dir)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo })
  let app
  try {
    app = await launchApp({ port: 9431, userData: path.join(root, 'userdata') })
    const ev = (expr) => app.evaluate(expr)
    const key = async (k, code, vk, modifiers = 0, text) => {
      await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(250)
    }
    const CTRL = 2
    const SHIFT = 8
    const escape = async () => {
      await key('Escape', 'Escape', 27)
      await sleep(350)
    }
    const closeDialogs = async () => {
      for (let i = 0; i < 4 && (await ev(`!!document.querySelector('[role="dialog"]')`)); i++) await escape()
    }
    const typeInto = async (selector, text) => {
      await ev(`document.querySelector(${js(selector)})?.focus()`)
      await key('a', 'KeyA', 65, CTRL)
      await key('Backspace', 'Backspace', 8)
      if (text.length > 0) await app.send('Input.insertText', { text })
      await sleep(300)
    }
    const openNewSession = async () => {
      await closeDialogs()
      await ev(`document.querySelector('[aria-label="New session"]')?.click()`)
      return waitFor(() => ev(`document.querySelector('[role=dialog] #new-session-folder') ? true : null`), 6000, 200)
    }
    await sleep(2000)

    // ---------- 5. wording on a fresh profile
    const usageText = await waitFor(() => ev(`/Usage shows after your first reply/.test(document.body.innerText) ? true : null`), 8000, 250)
    t.check('D142: the status bar says usage shows after the first reply', usageText === true)
    t.check('D142: the empty screen names the shortcuts key', await ev(`/for all keyboard shortcuts/.test(document.querySelector('[data-empty-shortcuts-hint]')?.innerText ?? '')`))

    // ---------- 1. the quick New session form
    t.check('the New session dialog opens', (await openNewSession()) === true)
    const quick = await ev(`({
      group: !!document.querySelector('#new-session-group'),
      args: !!document.querySelector('#new-session-args'),
      more: !!document.querySelector('[data-new-session-more]'),
      summary: document.querySelector('[data-new-session-more-summary]')?.innerText ?? '',
      recent: !!document.querySelector('[data-new-session-recent]')
    })`)
    t.check('D142: Group and extra args are folded under More options', !quick.group && !quick.args && quick.more, js(quick))
    t.check('D142: the closed row says what is inside', quick.summary === 'Group, status, extra args', quick.summary)
    t.check('D142: no Recent button before any session exists', !quick.recent)
    await typeInto('#new-session-folder', '')
    const blocked = await ev(`document.querySelector('[data-new-session-blocked]')?.innerText ?? ''`)
    t.check('D142: an empty folder says why Create is disabled', blocked === 'Pick a folder to create the session.', blocked)
    await typeInto('#new-session-folder', projA)
    t.check('D142: the reason goes once a folder is typed', await ev(`!document.querySelector('[data-new-session-blocked]')`))
    await ev(`document.querySelector('[data-new-session-more]').click()`)
    const opened = await waitFor(() => ev(`document.querySelector('#new-session-args') ? true : null`), 4000, 200)
    t.check('D142: More options opens the folded fields', opened === true)
    await closeDialogs()
    await openNewSession()
    t.check('D142: More options stays open the next time', await ev(`!!document.querySelector('#new-session-args')`))
    await ev(`document.querySelector('[data-new-session-more]').click()`)
    await sleep(300)
    await closeDialogs()

    // Two sessions give the Recent list its folders (newest first).
    await ev(`window.api.createSession({ cwd: ${js(projA)}, name: 'alpha', agent: 'shell' })`)
    await sleep(300)
    await ev(`window.api.createSession({ cwd: ${js(projB)}, name: 'beta', agent: 'shell' })`)
    await sleep(1200)
    await openNewSession()
    t.check('D142: More options stays closed after closing it', await ev(`!document.querySelector('#new-session-args')`))
    const recentButton = await waitFor(() => ev(`document.querySelector('[data-new-session-recent]') ? true : null`), 4000, 200)
    t.check('D142: a Recent button appears once sessions exist', recentButton === true)
    // Radix menus open on pointer down: send a real click.
    const point = await ev(`(() => { const r = document.querySelector('[data-new-session-recent]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await app.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    }
    const items = await waitFor(async () => {
      const list = await ev(`[...document.querySelectorAll('[data-new-session-recent-item]')].map((n) => n.getAttribute('data-new-session-recent-item'))`)
      return list.length > 0 ? list : null
    }, 4000, 200)
    t.check('D142: Recent lists both folders, newest first', js(items) === js([projB, projA]), js(items))
    await ev(`document.querySelector(${js(`[data-new-session-recent-item="${projA.replace(/\\/g, '\\\\')}"]`)})?.click()`)
    await sleep(400)
    const picked = await ev(`document.querySelector('#new-session-folder')?.value`)
    t.check('D142: picking a recent folder fills the Folder field', picked === projA, String(picked))
    await closeDialogs()

    // ---------- 2. Code mode empty screen
    await ev(`document.querySelector('[data-mode="code"]').click()`)
    const codeEmpty = await waitFor(() => ev(`(() => { const b = [...document.querySelectorAll('button')].find((n) => n.innerText.trim() === 'Add repository' && n.closest('.absolute')); return b ? true : null })()`), 6000, 200)
    t.check('D142: with no repository the Code empty screen offers Add repository', codeEmpty === true)
    t.check('D142: it explains why', await ev(`/No repositories yet/.test(document.body.innerText)`))
    await ev(`window.api.addRepo(${js(repo)})`)
    const worktreeButton = await waitFor(() => ev(`[...document.querySelectorAll('button')].some((n) => n.innerText.trim() === 'New worktree' && n.closest('.absolute')) ? true : null`), 6000, 200)
    t.check('D142: once a repository exists it offers New worktree', worktreeButton === true)
    await ev(`document.querySelector('[data-mode="ops"]').click()`)
    await sleep(800)

    // ---------- 3. keyboard shortcuts sheet
    await ev(`document.activeElement?.blur?.()`)
    await ev(`document.body.focus()`)
    await key('/', 'Slash', 191, CTRL)
    const sheet = await waitFor(() => ev(`document.querySelector('[data-shortcuts-dialog]') ? true : null`), 4000, 200)
    t.check('D142: Ctrl+/ opens the keyboard shortcuts sheet', sheet === true)
    const allRows = await ev(`document.querySelectorAll('[data-shortcut-row]').length`)
    t.check('D142: the sheet lists the app hotkeys', allRows >= 20, String(allRows))
    await typeInto('[data-shortcuts-filter]', 'grid')
    const gridRows = await ev(`[...document.querySelectorAll('[data-shortcut-row]')].map((n) => n.innerText)`)
    t.check('D142: the filter narrows the list', gridRows.length === 1 && /Grid view/.test(gridRows[0]), js(gridRows))
    await typeInto('[data-shortcuts-filter]', 'zzzz')
    t.check('D142: no match says so', await ev(`!!document.querySelector('[data-shortcuts-empty]')`))
    await escape()
    t.check('D142: Esc closes the sheet', await ev(`!document.querySelector('[data-shortcuts-dialog]')`))
    await key('K', 'KeyK', 75, APP_MOD | SHIFT) // the palette key is Cmd on macOS (D151 #30)
    await waitFor(() => ev(`document.querySelector('[cmdk-input]') ? true : null`), 4000, 200)
    await app.send('Input.insertText', { text: 'keyboard shortcuts' })
    await sleep(400)
    t.check('D142: the command palette has a Keyboard shortcuts item', await ev(`[...document.querySelectorAll('[cmdk-item]')].some((n) => /Keyboard shortcuts/.test(n.innerText))`))
    await closeDialogs()

    // ---------- 4. Settings search
    await key(',', 'Comma', 188, CTRL)
    const settingsOpen = await waitFor(() => ev(`document.querySelector('[data-settings-search]') ? true : null`), 5000, 200)
    t.check('D142: Settings has a search box', settingsOpen === true)
    await typeInto('[data-settings-search]', 'tray')
    const trayHit = await waitFor(() => ev(`(() => {
      const sections = [...document.querySelectorAll('[data-settings-search-section]')].filter((n) => !n.hidden).map((n) => n.getAttribute('data-settings-search-section'))
      return sections.length > 0 ? sections : null
    })()`), 5000, 200)
    t.check('D142: "tray" finds the General section', Array.isArray(trayHit) && trayHit.includes('general'), js(trayHit))
    const trayRows = await ev(`(() => {
      const body = document.querySelector('[data-settings-search-section="general"] [data-settings-search-body]')
      const rows = [...body.querySelectorAll(':scope > * > *')].filter((n) => !n.hidden && n.getAttribute('data-slot') !== 'separator')
      return rows.map((n) => n.textContent)
    })()`)
    t.check('D142: only the matching General rows stay', trayRows.length >= 1 && trayRows.every((r) => /tray/i.test(r)), js(trayRows))
    const navMarks = await ev(`[...document.querySelectorAll('[data-settings-nav-matched]')].map((n) => n.innerText.trim() + ':' + n.getAttribute('data-settings-nav-matched'))`)
    t.check('D142: the nav marks which sections match', navMarks.includes('General:true') && navMarks.includes('Statuses:false'), js(navMarks))
    await typeInto('[data-settings-search]', 'logs')
    const diag = await waitFor(() => ev(`document.querySelector('[data-settings-search-section="diagnostics"]')?.hidden === false ? true : null`), 4000, 200)
    t.check('D142: a section keyword ("logs") offers Diagnostics', diag === true)
    await typeInto('[data-settings-search]', 'zzzz nothing')
    const none = await waitFor(() => ev(`document.querySelector('[data-settings-search-empty]') ? true : null`), 4000, 200)
    t.check('D142: no match says so', none === true)
    await ev(`document.querySelector('[data-settings-search]').focus()`)
    await escape()
    const cleared = await ev(`({ value: document.querySelector('[data-settings-search]')?.value, open: !!document.querySelector('[role=dialog]') })`)
    t.check('D142: the first Esc clears the search and keeps Settings open', cleared.value === '' && cleared.open, js(cleared))
    await typeInto('[data-settings-search]', 'sound')
    await sleep(400)
    await ev(`document.querySelector('[data-settings-search-open="sound"]')?.click()`)
    await sleep(400)
    const jumped = await ev(`({ value: document.querySelector('[data-settings-search]')?.value, current: document.querySelector('nav[aria-label="Settings sections"] [aria-current="page"]')?.innerText.trim() })`)
    t.check('D142: a result heading opens its section', jumped.value === '' && jumped.current === 'Sound', js(jumped))
    if (process.env.E2E_SHOT_DIR) {
      await typeInto('[data-settings-search]', 'sleep')
      await sleep(500)
      const r = await app.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, 'settings-search.png'), Buffer.from(r.result.data, 'base64'))
    }
    await closeDialogs()
  } catch (error) {
    t.check('run completed without exception', false, String((error && error.stack) || error))
  } finally {
    t.summary()
    if (app) app.kill()
    await sleep(800)
    try { fs.rmSync(root, { recursive: true, force: true }) } catch {}
  }
}
main()
