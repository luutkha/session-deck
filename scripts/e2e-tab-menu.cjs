// D154, in the built app with real mouse events (CDP), Shell sessions seeded with old "last active" times:
//  1. the sidebar's Filter menu has Last active (Any time / Last day / Last 3 days / Last week / Last month) and each
//     choice shows only the sessions used inside it; the Filter button shows when a filter is on;
//  2. a horizontal tab's right-click menu has every row of the sidebar card's menu, in the same order, then the tab's
//     own rows; Rename renames in the tab, Keep awake toggles, Remove session opens the sidebar's confirm dialog;
//     hovering a tab shows the session's full name in a tooltip.
// Run: npx electron-vite build && node scripts/e2e-tab-menu.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9556
const js = (v) => JSON.stringify(v)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const LONG_NAME = 'A long session name that the tab has to cut short on screen'

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-tabmenu-')))
  const userData = path.join(root, 'userdata')
  const work = path.join(root, 'work')
  fs.mkdirSync(userData)
  fs.mkdirSync(work)
  const now = Date.now()
  const session = (n, name, agoMs) => ({
    id: `00000000-0000-4000-8000-00000000000${n}`, name, cwd: work, groupId: null, statusId: null, order: n,
    createdAt: now - 90 * DAY, lastActiveAt: now - agoMs, claudeArgs: [], agent: 'shell'
  })
  const seeded = [
    session(1, 'today one', 2 * HOUR),
    session(2, 'two days', 2 * DAY),
    session(3, 'five days', 5 * DAY),
    session(4, 'twenty days', 20 * DAY),
    session(5, LONG_NAME, 60 * DAY)
  ]
  fs.writeFileSync(path.join(userData, 'sessiondeck-store.json'), JSON.stringify({ version: 1, groups: [], statuses: [], groupOrder: [], sessions: seeded }))
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (e) => app.evaluate(e)
    const mouse = (type, x, y, button = 'none', buttons = 0) => app.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1 })
    const rectOf = (selector) => ev(`(() => { const n = ${selector}; if (!n) return null; n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    const click = async (selector, label, button = 'left') => {
      const r = await rectOf(selector)
      if (r === null) throw new Error(`target not found: ${label}`)
      await mouse('mouseMoved', r.x, r.y)
      await mouse('mousePressed', r.x, r.y, button, button === 'left' ? 1 : 2)
      await mouse('mouseReleased', r.x, r.y, button, 0)
      await sleep(350)
    }
    const q = (css) => `document.querySelector(${js(css)})`
    const cardNames = () => ev(`[...document.querySelectorAll('[data-session-card]')].filter((n) => !n.closest('[data-closed-card]')).map((n) => n.innerText.split('\\n')[0].trim())`)
    const menuRows = (container) => ev(`[...(${container})?.querySelectorAll('[role=menuitem]') ?? []].map((n) => n.textContent.replace(/\\s+/g, ' ').trim())`)
    const escape = async () => {
      await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(300)
    }

    // ---- 1. Last active filter
    const all = await waitFor(async () => ((await cardNames()).length === 5 ? true : null), 10000, 200)
    t.check('the five seeded sessions are listed', all === true, js(await cardNames()))
    const filterButton = `document.querySelector('[aria-label^="Filter and group by"]')`
    t.check('the Filter button shows no filter at first', (await ev(`${filterButton}?.dataset.filterOn`)) === 'false')
    const choose = async (window) => {
      if (!(await ev(`!!${q(`[data-last-active="${window}"]`)}`))) await click(filterButton, 'Filter button')
      await waitFor(() => ev(`!!${q(`[data-last-active="${window}"]`)} || null`), 3000, 100)
      await click(q(`[data-last-active="${window}"]`), `Last active ${window}`)
    }
    const expectNames = async (label, expected) => {
      const got = await waitFor(async () => { const n = await cardNames(); return js(n) === js(expected) ? n : null }, 4000, 150)
      t.check(label, got !== null, js(await cardNames()))
    }
    await click(filterButton, 'Filter button')
    const labels = await ev(`[...document.querySelectorAll('[data-last-active]')].map((n) => n.textContent.trim())`)
    t.check('the menu offers Any time, Last day, Last 3 days, Last week, Last month', js(labels) === js(['Any time', 'Last day', 'Last 3 days', 'Last week', 'Last month']), js(labels))
    await choose('1d')
    await expectNames('Last day: only the session used 2 hours ago', ['today one'])
    t.check('...the menu stays open to pick another', await ev(`!!${q('[data-last-active="3d"]')}`))
    await choose('3d')
    await expectNames('Last 3 days: adds the one from 2 days ago', ['today one', 'two days'])
    await choose('1w')
    await expectNames('Last week: adds the one from 5 days ago', ['today one', 'two days', 'five days'])
    await choose('1m')
    await expectNames('Last month: adds the one from 20 days ago (not 60)', ['today one', 'two days', 'five days', 'twenty days'])
    await escape()
    t.check('the Filter button shows a filter is on', (await ev(`${filterButton}?.dataset.filterOn`)) === 'true')
    await choose('any')
    await expectNames('Any time: all five again', ['today one', 'two days', 'five days', 'twenty days', LONG_NAME])
    await escape()
    t.check('...and the Filter button is plain again', (await ev(`${filterButton}?.dataset.filterOn`)) === 'false')

    // ---- 2. tab menu = card menu + tab rows
    const [s1, s2, , , s5] = seeded
    for (const s of [s1, s5]) await click(q(`[data-session-card="${s.id}"]`), `card ${s.name}`)
    const tabsOpen = await waitFor(() => ev(`!!${q(`[data-tab-id="${s1.id}"]`)} && !!${q(`[data-tab-id="${s5.id}"]`)} || null`), 8000, 200)
    t.check('clicking two cards opens two tabs', tabsOpen === true)
    await waitFor(async () => { const st = await ev('window.api.getStore()'); return st.runtime.find((r) => r.sessionId === s1.id)?.run === 'running' || null }, 15000, 300)

    await click(q(`[data-session-card="${s1.id}"]`), 'card menu', 'right')
    const cardRows = await waitFor(async () => { const r = await menuRows(`document.querySelector('[role=menu]')`); return r.length > 0 ? r : null }, 3000, 100)
    await escape()
    await click(q(`[data-tab-id="${s1.id}"]`), 'tab menu', 'right')
    const tabRows = await waitFor(async () => { const r = await menuRows(q('[data-tab-menu]')); return r.length > 0 ? r : null }, 3000, 100)
    t.check('the tab menu starts with every row of the card menu, in order', !!cardRows && !!tabRows && js(tabRows.slice(0, cardRows.length)) === js(cardRows), `card ${js(cardRows)} tab ${js(tabRows)}`)
    const extra = tabRows ? tabRows.slice(cardRows ? cardRows.length : 0) : []
    t.check('...then its own rows: Open to the side, Close other sessions, Close all in this folder', js(extra) === js(['Open to the side', 'Close other sessions', 'Close all in this folder']), js(extra))
    t.check('...which include Rename, Set status, Move to group, Keep awake, Remove session', ['Rename', 'Set status', 'Move to group', 'Keep awake', 'Close session', 'Remove session'].every((x) => (tabRows ?? []).includes(x)), js(tabRows))

    // Keep awake from the tab
    await click(`[...document.querySelectorAll('[data-tab-menu] [role=menuitem]')].find((n) => n.textContent.trim() === 'Keep awake')`, 'Keep awake')
    const awake = await waitFor(async () => ((await ev('window.api.getStore()')).data.sessions.find((s) => s.id === s1.id)?.keepAwake === true ? true : null), 4000, 150)
    t.check('Keep awake from the tab menu sets it on the session', awake === true)

    // Rename in the tab
    await click(q(`[data-tab-id="${s1.id}"]`), 'tab menu (rename)', 'right')
    await waitFor(() => ev(`!!${q('[data-tab-menu]')} || null`), 3000, 100)
    await click(`[...document.querySelectorAll('[data-tab-menu] [role=menuitem]')].find((n) => n.textContent.trim() === 'Rename')`, 'Rename')
    const editing = await waitFor(() => ev(`document.activeElement?.closest('[data-tab-id="${s1.id}"]') && document.activeElement.tagName === 'INPUT' || null`), 3000, 100)
    t.check('Rename opens a focused field in the tab itself', editing === true)
    await app.send('Input.insertText', { text: 'renamed in tab' })
    await app.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    const renamed = await waitFor(async () => ((await ev('window.api.getStore()')).data.sessions.find((s) => s.id === s1.id)?.name === 'renamed in tab' ? true : null), 4000, 150)
    t.check('Enter saves the new name', renamed === true)
    t.check('...the tab and the sidebar card show it', (await waitFor(() => ev(`(${q(`[data-tab-id="${s1.id}"]`)}?.innerText.includes('renamed in tab') && ${q(`[data-session-card="${s1.id}"]`)}?.innerText.includes('renamed in tab')) || null`), 3000, 150)) === true)

    // Remove session goes to the sidebar's confirm dialog
    await click(q(`[data-tab-id="${s1.id}"]`), 'tab menu (remove)', 'right')
    await waitFor(() => ev(`!!${q('[data-tab-menu]')} || null`), 3000, 100)
    await click(`[...document.querySelectorAll('[data-tab-menu] [role=menuitem]')].find((n) => n.textContent.trim() === 'Remove session')`, 'Remove session')
    const confirm = await waitFor(() => ev(`[...document.querySelectorAll('[role=alertdialog],[role=dialog]')].some((n) => n.innerText.includes('renamed in tab')) || null`), 3000, 150)
    t.check('Remove session asks first, in the same dialog as the sidebar', confirm === true)
    await escape()
    t.check('...cancelling keeps the session', (await ev('window.api.getStore()')).data.sessions.some((s) => s.id === s1.id))

    // Tooltip with the full name
    const tab5 = await rectOf(q(`[data-tab-id="${s5.id}"]`))
    t.check('the long name is cut short in the tab', await ev(`(() => { const n = ${q(`[data-tab-id="${s5.id}"] [data-tab-title]`)}; return !!n && n.scrollWidth > n.clientWidth })()`))
    await mouse('mouseMoved', tab5.x, tab5.y)
    const tip = await waitFor(() => ev(`${q('[data-tab-tooltip]')}?.textContent ?? null`), 4000, 100)
    t.check('hovering the tab shows the full session name in a tooltip', tip === LONG_NAME, String(tip))
    await mouse('mouseMoved', 5, 300)
    void s2
    for (const s of [s1, s5]) await ev(`window.api.ptyWrite(${js(s.id)}, 'exit\\r')`).catch(() => undefined)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
