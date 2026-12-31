// D151 (#8): the Changes panel compares a worktree with another branch, tag or commit. Real clicks in the built app's
// detached Changes window: the bar says "Compared with base (main)", the picker lists branches, tags and commits,
// picking a tag narrows the list to what changed since it, a typed unknown ref is refused with a readable line, the
// choice is saved on the worktree (store + restart), hunk discard is hidden while comparing, and Base puts it back.
// Run: npx electron-vite build && node scripts/e2e-compare.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, connectPage, pageTargets } = require('./e2e-lib.cjs')

const PORT = 9537
const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

async function openDetached(app, worktreeId) {
  const before = new Set((await pageTargets(PORT)).map((p) => p.id))
  await app.evaluate(`window.api.detachChanges(${js(worktreeId)})`)
  const target = await waitFor(async () => (await pageTargets(PORT)).find((p) => !before.has(p.id)) ?? null, 15000, 300)
  if (!target) throw new Error('no detached Changes window')
  const page = await connectPage(target.webSocketDebuggerUrl)
  await waitFor(() => page.evaluate(`!!document.querySelector('[data-compare-picker]') || null`), 15000, 200)
  return page
}

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-compare-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const repo = path.join(root, 'cmp-app')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'core.autocrlf', 'false')
  for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(repo, f), `${f}\nline 2\n`)
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  let app
  let page
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    const r = await ev(`window.api.addRepo(${js(repo)})`)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`).catch(() => undefined)
    const created = await ev(`window.api.createWorktree({ repoId: ${js(r.id)}, name: 'cmp work', agent: 'shell', baseBranch: 'main', source: 'new' })`)
    const wt = created.worktree
    // Two commits in the worktree with a tag between them, plus an uncommitted edit.
    fs.appendFileSync(path.join(wt.path, 'a.txt'), 'first change\n')
    git(wt.path, 'commit', '-qam', 'First change')
    git(wt.path, 'tag', 'checkpoint')
    fs.appendFileSync(path.join(wt.path, 'b.txt'), 'second change\n')
    git(wt.path, 'commit', '-qam', 'Second change')
    fs.appendFileSync(path.join(wt.path, 'c.txt'), 'not committed\n')

    page = await openDetached(app, wt.id)
    const label = () => page.evaluate(`document.querySelector('[data-compare-label]')?.innerText ?? null`)
    const files = () => page.evaluate(`[...document.querySelectorAll('[data-changes-list] [role=option], [data-changes-list] [data-change-path]')].map((n) => n.getAttribute('data-change-path') ?? n.innerText.split('\\n')[0])`)
    const paths = async () => (await page.evaluate(`window.api.getWorktreeChanges(${js(wt.id)})`)).files.map((f) => f.path)
    await waitFor(async () => ((await label()) === 'Compared with base (main)' ? true : null), 10000, 200)
    t.check('the bar says it compares with the base branch', (await label()) === 'Compared with base (main)', String(await label()))
    t.check('...and the list has all three changed files', js(await paths()) === js(['a.txt', 'b.txt', 'c.txt']), js(await paths()))

    await page.click('[data-compare-picker]')
    await waitFor(() => page.evaluate(`document.querySelectorAll('[data-compare-option]').length > 1 || null`), 8000, 150)
    const offered = await page.evaluate(`[...document.querySelectorAll('[data-compare-option]')].map((n) => n.getAttribute('data-compare-option'))`)
    t.check('the picker offers Base, the worktree branch, the tag and recent commits', offered[0] === 'base' && offered.includes(wt.branch) && offered.includes('checkpoint') && offered.some((o) => /^[0-9a-f]{40}$/.test(o)), js(offered))
    const commitText = await page.evaluate(`[...document.querySelectorAll('[data-compare-option]')].map((n) => n.innerText).join('|')`)
    t.check('commits show their subject', commitText.includes('Second change') && commitText.includes('First change'))

    await page.click('[data-compare-option="checkpoint"]')
    const narrowed = await waitFor(async () => ((await label()) === 'Compared with checkpoint' ? true : null), 8000, 200)
    t.check('picking the tag compares with it', narrowed === true, String(await label()))
    const sinceTag = await waitFor(async () => { const p = await paths(); return js(p) === js(['b.txt', 'c.txt']) ? p : null }, 8000, 300)
    t.check('...and only what changed since the tag is listed', sinceTag !== null, js(await paths()))
    const shown = await waitFor(async () => { const txt = await page.evaluate(`document.querySelector('[data-changes-list]')?.innerText ?? ''`); return txt.includes('b.txt') && !txt.includes('a.txt') ? true : null }, 8000, 300)
    t.check('the window list shows b.txt and not a.txt', shown === true)
    const saved = await ev(`window.api.getStore().then((s) => s.data.worktrees.find((w) => w.id === ${js(wt.id)}).compareRef)`)
    t.check('the choice is saved on the worktree', saved === 'checkpoint', String(saved))
    // The diff of b.txt shows no hunk discard button while comparing with another ref.
    await page.click('[data-changes-list] [data-change-path="b.txt"]')
    await sleep(800)
    const hunkButtons = await page.evaluate(`document.querySelectorAll('[data-discard-hunk]').length`)
    t.check('hunk discard is hidden while comparing with another ref', hunkButtons === 0, String(hunkButtons))

    // A typed unknown ref is refused and nothing changes.
    await page.click('[data-compare-picker]')
    await waitFor(() => page.evaluate(`!!document.querySelector('[data-compare-input]') || null`), 5000, 150)
    await page.click('[data-compare-input]')
    await page.type('no-such-ref')
    await page.key('Enter', 'Enter', 13)
    const err = await waitFor(() => page.evaluate(`document.querySelector('[data-compare-error]')?.innerText ?? null`), 5000, 150)
    t.check('an unknown typed ref is refused with a readable line', !!err && err.includes('"no-such-ref" is not a branch, tag or commit'), String(err))
    t.check('...and the comparison stays on the tag', (await ev(`window.api.getStore().then((s) => s.data.worktrees.find((w) => w.id === ${js(wt.id)}).compareRef)`)) === 'checkpoint')
    // A typed sha works.
    const firstSha = git(wt.path, 'rev-parse', 'HEAD~1')
    await page.evaluate(`(() => { const i = document.querySelector('[data-compare-input]'); i.focus(); i.select() })()`)
    await page.type(firstSha.slice(0, 10))
    await page.key('Enter', 'Enter', 13)
    const typedOk = await waitFor(async () => ((await label()) === `Compared with ${firstSha.slice(0, 10)}` ? true : null), 8000, 200)
    t.check('a typed short sha is accepted', typedOk === true, String(await label()))
    await page.key('Escape', 'Escape', 27)

    // Restart: the comparison survives.
    page.close()
    page = null
    await ev('window.api.quitApp()').catch(() => undefined)
    await waitFor(async () => { try { await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(1000) }); return null } catch { return true } }, 20000, 300)
    app.kill()
    await sleep(800)
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const afterRestart = await app.evaluate(`window.api.getWorktreeChanges(${js(wt.id)})`)
    t.check('after a restart the worktree still compares with the typed sha', afterRestart.compareRef === firstSha.slice(0, 10) && js(afterRestart.files.map((f) => f.path)) === js(['b.txt', 'c.txt']), js({ ref: afterRestart.compareRef, files: afterRestart.files.map((f) => f.path) }))

    // The detached window comes back by itself after a restart (WIN-8): find the page that has the picker.
    page = await waitFor(async () => {
      for (const target of await pageTargets(PORT)) {
        const candidate = await connectPage(target.webSocketDebuggerUrl)
        if (await candidate.evaluate(`!!document.querySelector('[data-compare-picker]')`).catch(() => false)) return candidate
        candidate.close()
      }
      return null
    }, 20000, 500)
    if (!page) page = await openDetached(app, wt.id)
    t.check('the reopened window shows the saved comparison', (await waitFor(async () => ((await label()) === `Compared with ${firstSha.slice(0, 10)}` ? true : null), 8000, 200)) === true, String(await label()))
    await page.click('[data-compare-picker]')
    await page.click('[data-compare-option="base"]')
    const back = await waitFor(async () => ((await label()) === 'Compared with base (main)' ? true : null), 8000, 200)
    t.check('Base puts the comparison back', back === true, String(await label()))
    t.check('...with all three files and no compare ref saved', js(await paths()) === js(['a.txt', 'b.txt', 'c.txt']) && (await app.evaluate(`window.api.getStore().then((s) => s.data.worktrees.find((w) => w.id === ${js(wt.id)}).compareRef ?? null)`)) === null)
    await page.click('[data-changes-list] [data-change-path="c.txt"]')
    const hunksAtBase = await waitFor(() => page.evaluate(`document.querySelectorAll('[data-discard-hunk]').length || null`), 8000, 200)
    t.check('back at the base, hunk discard is offered again', (hunksAtBase ?? 0) > 0, String(hunksAtBase))
    void files
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (page) page.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
