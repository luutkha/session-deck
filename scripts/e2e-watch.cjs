// D151 Wave 5 (#28): an open Changes view follows the worktree's files by watching them, not by the 10 s poll. In the
// detached Changes window (which gets no broadcasts, so only the watch can tell it): a new file appears within 3 s, a
// commit made in a terminal clears the "uncommitted" mark within 3 s, and closing the window stops the watch.
// Run: npx electron-vite build && node scripts/e2e-watch.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { waitFor, makeChecker, launchApp, connectPage, pageTargets, sleep, connectMain } = require('./e2e-lib.cjs')

const PORT = 9552
const INSPECT = 9553
const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-watch-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const repo = path.join(root, 'watch-app')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  let app
  let page
  let inspector
  try {
    app = await launchApp({ port: PORT, userData, extraArgs: [`--inspect=${INSPECT}`] })
    inspector = await connectMain(INSPECT)
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`)
    const r = await ev(`window.api.addRepo(${js(repo)})`)
    const wt = (await ev(`window.api.createWorktree({ repoId: ${js(r.id)}, name: 'watch work', agent: 'shell', baseBranch: 'main', source: 'new' })`)).worktree
    const before = new Set((await pageTargets(PORT)).map((p) => p.id))
    await ev(`window.api.detachChanges(${js(wt.id)})`)
    const target = await waitFor(async () => (await pageTargets(PORT)).find((p) => !before.has(p.id)) ?? null, 15000, 300)
    page = await connectPage(target.webSocketDebuggerUrl)
    const listed = () => page.evaluate(`[...document.querySelectorAll('[data-change-path]')].map((n) => n.getAttribute('data-change-path') + (n.getAttribute('data-uncommitted') === 'true' ? '*' : ''))`)
    await waitFor(() => page.evaluate(`!!document.querySelector('[data-compare-picker]') || null`), 15000, 200)
    await sleep(1500) // the watch is armed once the view mounted

    fs.writeFileSync(path.join(wt.path, 'new.txt'), 'hello\n')
    const t0 = Date.now()
    const seen = await waitFor(async () => ((await listed()).includes('new.txt*') ? Date.now() - t0 : null), 8000, 100)
    t.check('a new file shows up within 3 s (no 10 s poll wait)', seen !== null && seen < 3000, `${String(seen)} ms`)

    git(wt.path, 'add', '.')
    git(wt.path, 'commit', '-q', '-m', 'add new')
    const t1 = Date.now()
    const committed = await waitFor(async () => ((await listed()).includes('new.txt') ? Date.now() - t1 : null), 8000, 100)
    t.check('a commit from a terminal clears the uncommitted mark within 3 s', committed !== null && committed < 3000, `${String(committed)} ms ${js(await listed())}`)

    const watchedNow = () => ev('window.api.watchedWorktreeCount()')
    const open = await watchedNow()
    t.check('main watches this one worktree while the view is open', open === 1, String(open))
    // Close the detached window itself (no attach: attaching docks the view in the main window, which then watches it).
    await page.evaluate('window.close()').catch(() => undefined)
    page.close()
    page = null
    const closed = await waitFor(async () => ((await watchedNow()) === 0 ? true : null), 8000, 300)
    t.check('closing the window stops that watch', closed === true, String(await watchedNow()))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (page) page.close()
    if (inspector) inspector.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
