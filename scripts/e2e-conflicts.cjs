// D151 (#9): the conflict view in the built app's detached Changes window, by real clicks. A worktree merges main and
// stops on two conflicts (a.txt both sides, b.txt deleted here and edited on main, c.txt in diff3 style): the
// operation bar says so, rows carry a Conflict badge, the commit box is hidden, a block's "Use theirs" writes the file,
// Mark resolved stages it, b.txt is deleted, "Commit merge" makes a two-parent commit; a second conflict is aborted
// (asks first) and HEAD is back where it was.
// Run: npx electron-vite build && node scripts/e2e-conflicts.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, connectPage, pageTargets } = require('./e2e-lib.cjs')

const PORT = 9538
const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
const tryGit = (cwd, ...args) => { try { git(cwd, ...args) } catch { /* stops on conflicts */ } }

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-conflicts-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const repo = path.join(root, 'cf-app')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'top\nshared line\nbottom\n')
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b original\n')
  fs.writeFileSync(path.join(repo, 'c.txt'), 'c1\nc2\nc3\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  let app
  let page
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`)
    const r = await ev(`window.api.addRepo(${js(repo)})`)
    const wt = (await ev(`window.api.createWorktree({ repoId: ${js(r.id)}, name: 'cf work', agent: 'shell', baseBranch: 'main', source: 'new' })`)).worktree
    // main moves on; the worktree branch changes the same lines and deletes b.txt.
    fs.writeFileSync(path.join(repo, 'a.txt'), 'top\nline from main\nbottom\n')
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b edited on main\n')
    fs.writeFileSync(path.join(repo, 'c.txt'), 'c1\nc2 main\nc3\n')
    git(repo, 'commit', '-qam', 'main side')
    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'top\nline from branch\nbottom\n')
    git(wt.path, 'rm', '-q', 'b.txt')
    fs.writeFileSync(path.join(wt.path, 'c.txt'), 'c1\nc2 branch\nc3\n')
    git(wt.path, 'commit', '-qam', 'branch side')
    tryGit(wt.path, '-c', 'merge.conflictStyle=diff3', 'merge', 'main')
    const head = git(wt.path, 'rev-parse', 'HEAD')

    const before = new Set((await pageTargets(PORT)).map((p) => p.id))
    await ev(`window.api.detachChanges(${js(wt.id)})`)
    const target = await waitFor(async () => (await pageTargets(PORT)).find((p) => !before.has(p.id)) ?? null, 15000, 300)
    page = await connectPage(target.webSocketDebuggerUrl)
    const pv = (e) => page.evaluate(e)
    const barText = () => pv(`document.querySelector('[data-operation-text]')?.innerText ?? null`)
    const badges = () => pv(`[...document.querySelectorAll('[data-change-path][data-conflict="true"]')].map((n) => n.getAttribute('data-change-path')).sort()`)
    await waitFor(async () => ((await barText()) ?? '').includes('Merge in progress') || null, 15000, 300)
    t.check('the operation bar says a merge stopped on 3 files', (await barText()) === 'Merge in progress: 3 files have conflicts.', String(await barText()))
    t.check('the conflicted rows carry a Conflict badge', js(await badges()) === js(['a.txt', 'b.txt', 'c.txt']), js(await badges()))
    t.check('the commit box is hidden while the merge is stopped', (await pv(`!!document.querySelector('[data-git-commit-box]')`)) === false)
    t.check('conflicted rows have no discard button and no commit tick', (await pv(`document.querySelectorAll('[data-change-path][data-conflict="true"] [data-discard-file], [data-change-path][data-conflict="true"] [role=checkbox]').length`)) === 0)
    t.check('Commit merge is disabled while conflicts remain', (await pv(`document.querySelector('[data-operation-continue]')?.disabled`)) === true)

    // a.txt: one block, take theirs.
    await page.click('[data-change-path="a.txt"]')
    await waitFor(() => pv(`document.querySelector('[data-conflict-view="a.txt"] [data-conflict-block]') ? true : null`), 8000, 200)
    if (process.env.E2E_SHOT_DIR) {
      const shot = await page.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, 'conflict-view.png'), Buffer.from(shot.result.data, 'base64'))
    }
    const blockText = await pv(`document.querySelector('[data-conflict-block="0"]').innerText`)
    t.check('the conflict view shows both sides of the block', blockText.includes('line from branch') && blockText.includes('line from main'), blockText.slice(0, 200))
    t.check('...with Use ours / theirs / both / base', (await pv(`[...document.querySelectorAll('[data-conflict-block="0"] [data-conflict-pick]')].map((b) => b.getAttribute('data-conflict-pick')).join(',')`)) === 'ours,theirs,both,base')
    t.check('Mark resolved is disabled while a block is left', (await pv(`document.querySelector('[data-conflict-mark="keep"]')?.disabled`)) === true)
    await page.click('[data-conflict-block="0"] [data-conflict-pick="theirs"]')
    const written = await waitFor(() => (fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8') === 'top\nline from main\nbottom\n' ? true : null), 8000, 200)
    t.check('Use theirs writes their line into the file on disk', written === true, fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8'))
    await waitFor(() => pv(`document.querySelector('[data-conflict-mark="keep"]')?.disabled === false || null`), 8000, 200)
    await page.click('[data-conflict-mark="keep"]')
    const staged = await waitFor(async () => (!(await badges()).includes('a.txt') ? true : null), 10000, 300)
    t.check('Mark resolved stages a.txt (its badge goes)', staged === true, js(await badges()))

    // c.txt (diff3): the base is shown and Use both keeps both lines.
    await page.click('[data-change-path="c.txt"]')
    await waitFor(() => pv(`document.querySelector('[data-conflict-view="c.txt"] [data-conflict-pick="base"]') ? true : null`), 8000, 200)
    t.check('a diff3 block also offers Use base', (await pv(`!!document.querySelector('[data-conflict-view="c.txt"] [data-conflict-pick="base"]')`)) === true)
    await page.click('[data-conflict-view="c.txt"] [data-conflict-pick="both"]')
    await waitFor(() => (fs.readFileSync(path.join(wt.path, 'c.txt'), 'utf8') === 'c1\nc2 branch\nc2 main\nc3\n' ? true : null), 8000, 200)
    t.check('Use both keeps our line then theirs', fs.readFileSync(path.join(wt.path, 'c.txt'), 'utf8') === 'c1\nc2 branch\nc2 main\nc3\n')
    await waitFor(() => pv(`document.querySelector('[data-conflict-mark="keep"]')?.disabled === false || null`), 8000, 200)
    await page.click('[data-conflict-mark="keep"]')
    await waitFor(async () => (!(await badges()).includes('c.txt') ? true : null), 10000, 300)

    // b.txt: deleted here, edited there -> Delete file.
    await page.click('[data-change-path="b.txt"]')
    await waitFor(() => pv(`document.querySelector('[data-conflict-view="b.txt"] [data-conflict-mark="delete"]') ? true : null`), 8000, 200)
    t.check('a modify/delete conflict offers Delete file', true)
    await page.click('[data-conflict-view="b.txt"] [data-conflict-mark="delete"]')
    await waitFor(async () => ((await badges()).length === 0 ? true : null), 10000, 300)
    t.check('Delete file removes b.txt and its conflict', !fs.existsSync(path.join(wt.path, 'b.txt')) && (await badges()).length === 0)
    const ready = await waitFor(async () => ((await barText()) === 'Merge in progress. Every conflict is resolved: Continue finishes it.' ? true : null), 8000, 300)
    t.check('the bar says every conflict is resolved', ready === true, String(await barText()))
    await page.click('[data-operation-continue]')
    const done = await waitFor(async () => ((await barText()) === null ? true : null), 15000, 300)
    t.check('Commit merge finishes the merge (the bar goes)', done === true, String(await barText()))
    t.check('...with a two-parent merge commit', git(wt.path, 'log', '-1', '--format=%P').split(' ').length === 2)
    t.check('...and the commit box is back for later edits', (await pv(`document.querySelector('[data-operation-bar]') === null`)) === true)

    // A second conflict, aborted.
    fs.writeFileSync(path.join(repo, 'a.txt'), 'top\nmain again\nbottom\n')
    git(repo, 'commit', '-qam', 'main again')
    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'top\nbranch again\nbottom\n')
    git(wt.path, 'commit', '-qam', 'branch again')
    const beforeAbort = git(wt.path, 'rev-parse', 'HEAD')
    tryGit(wt.path, 'merge', 'main')
    await page.evaluate(`document.querySelector('[aria-label="Refresh changes"]')?.click()`)
    await waitFor(async () => ((await barText()) ?? '').includes('1 file has conflicts') || null, 15000, 300)
    t.check('a second stopped merge is seen (1 file)', (await barText()) === 'Merge in progress: 1 file has conflicts.', String(await barText()))
    await page.click('[data-operation-abort]')
    await waitFor(() => pv(`document.querySelector('[data-operation-abort-confirm]') ? true : null`), 5000, 150)
    t.check('Abort asks first', (await pv(`document.querySelector('[data-operation-abort-confirm]')?.innerText ?? ''`)).includes('goes back to how it was'))
    await page.click('[data-operation-abort-ok]')
    const aborted = await waitFor(async () => ((await barText()) === null ? true : null), 15000, 300)
    t.check('Abort ends the merge and HEAD is where it was', aborted === true && git(wt.path, 'rev-parse', 'HEAD') === beforeAbort && fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8').includes('branch again'))
    void head
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (page) page.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
