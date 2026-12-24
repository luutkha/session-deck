// D123 (#16): the Closed section's search, Restore all and Delete all in the real built app. Six Shell sessions are
// closed; the search box appears (more than five), filters by name and folder (accents ignored), "Restore all"
// reopens only the matching ones after a confirm, Cancel on "Delete all" changes nothing, and "Delete all" removes
// the rest from the store forever. Run: npx electron-vite build && node scripts/e2e-closed.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9532
const js = (value) => JSON.stringify(value)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-closed-')))
  const work = path.join(root, 'work')
  const plans = path.join(root, 'plans')
  fs.mkdirSync(work)
  fs.mkdirSync(plans)
  let app
  try {
    app = await launchApp({ port: PORT })
    await sleep(1200)
    const ev = (expression) => app.evaluate(expression)
    const store = async () => (await ev('window.api.getStore()')).data
    const names = ['alpha one', 'alpha two', 'Bản vẽ', 'gamma', 'delta', 'epsilon']
    const ids = []
    for (const name of names) {
      const s = await ev(`window.api.createSession({ cwd: ${js(name === 'Bản vẽ' ? plans : work)}, name: ${js(name)}, agent: 'shell' })`)
      ids.push(s.id)
    }
    await sleep(1500)
    for (const id of ids) await ev(`window.api.closeSession(${js(id)})`)
    const allClosed = await waitFor(async () => ((await store()).sessions.filter((s) => typeof s.closedAt === 'number').length === 6 ? true : null), 10000, 300)
    t.check('six sessions are closed', allClosed === true)

    // Open the Closed section.
    await waitFor(() => ev(`!![...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.startsWith('Closed'))`), 8000, 200)
    await ev(`(() => { const b = [...document.querySelectorAll('button[aria-expanded]')].find((n) => n.innerText.startsWith('Closed')); if (b.getAttribute('aria-expanded') === 'false') b.click() })()`)
    const search = await waitFor(() => ev(`!!document.querySelector('[data-closed-search]') || null`), 5000, 200)
    t.check('with more than five closed sessions the search box shows', search === true)
    const shownCards = () => ev(`[...document.querySelectorAll('[data-closed-card]')].map((n) => n.getAttribute('data-closed-card'))`)

    // Type into the search box like a person.
    await ev(`document.querySelector('[data-closed-search]').focus()`)
    await app.send('Input.insertText', { text: 'alpha' })
    const alpha = await waitFor(async () => { const c = await shownCards(); return c.length === 2 ? c : null }, 5000, 200)
    t.check('"alpha" keeps the two alpha sessions', !!alpha && alpha.every((id) => [ids[0], ids[1]].includes(id)), js(await shownCards()))

    await ev(`(() => { const i = document.querySelector('[data-closed-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await app.send('Input.insertText', { text: 'ban ve' })
    const accented = await waitFor(async () => { const c = await shownCards(); return c.length === 1 ? c : null }, 5000, 200)
    t.check('"ban ve" finds "Bản vẽ" (accents ignored)', !!accented && accented[0] === ids[2], js(await shownCards()))

    await ev(`(() => { const i = document.querySelector('[data-closed-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await app.send('Input.insertText', { text: 'alpha' })
    await waitFor(async () => ((await shownCards()).length === 2 ? true : null), 5000, 200)

    // Restore all (of the matching two), confirmed.
    await ev(`document.querySelector('[data-closed-restore-all]').click()`)
    const restoreDialog = await waitFor(() => ev(`document.querySelector('[role=alertdialog]')?.innerText ?? null`), 5000, 200)
    t.check('Restore all asks first and names the count', !!restoreDialog && /Restore 2 sessions/.test(restoreDialog) && /match the search/.test(restoreDialog), String(restoreDialog))
    await ev(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.innerText.trim() === 'Restore').click()`)
    const reopened = await waitFor(async () => {
      const s = await store()
      const open = s.sessions.filter((x) => x.closedAt === undefined).map((x) => x.id)
      return open.length === 2 && open.includes(ids[0]) && open.includes(ids[1]) ? open : null
    }, 10000, 300)
    t.check('only the two matching sessions are reopened', !!reopened, js((await store()).sessions.map((x) => [x.name, x.closedAt === undefined])))

    // Clear the search: four left. Delete all, Cancel first.
    await ev(`(() => { const i = document.querySelector('[data-closed-search]'); if (!i) return; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await waitFor(async () => ((await shownCards()).length === 4 ? true : null), 5000, 200)
    t.check('with four closed left the search box is gone', (await ev(`!!document.querySelector('[data-closed-search]')`)) === false)
    await ev(`document.querySelector('[data-closed-delete-all]').click()`)
    const deleteDialog = await waitFor(() => ev(`document.querySelector('[role=alertdialog]')?.innerText ?? null`), 5000, 200)
    t.check('Delete all asks first: 4 sessions, forever', !!deleteDialog && /Delete 4 sessions/.test(deleteDialog) && /cannot be undone/.test(deleteDialog), String(deleteDialog))
    await ev(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.innerText.trim() === 'Cancel').click()`)
    await sleep(600)
    t.check('Cancel deletes nothing', (await store()).sessions.length === 6)

    await ev(`document.querySelector('[data-closed-delete-all]').click()`)
    await waitFor(() => ev(`!!document.querySelector('[role=alertdialog]') || null`), 5000, 200)
    await ev(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.innerText.trim() === 'Delete forever').click()`)
    const left = await waitFor(async () => { const s = await store(); return s.sessions.length === 2 ? s.sessions : null }, 10000, 300)
    t.check('Delete all removes the four closed sessions from the store', !!left && left.every((x) => x.closedAt === undefined), js((await store()).sessions.map((x) => x.name)))
    t.check('the Closed section is gone with nothing closed', (await ev(`!![...document.querySelectorAll('button[aria-expanded]')].find((b) => b.innerText.startsWith('Closed'))`)) === false)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
