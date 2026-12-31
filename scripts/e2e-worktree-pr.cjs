// D151 (Wave 3): PR + CI status per worktree in the built app. A fake `gh` first on PATH (signed in; `pr view` answers
// from a JSON file the test rewrites; no file = "no pull requests found") and a GitHub remote: no pill without a PR;
// failing checks show a red "#7" pill in the Code sidebar with the failing check names and a "Checks failing (lint)"
// line in the Changes window; passing turns it green, merged violet; Open opens the PR page main read from gh.
// Never the real gh or network. Run: npx electron-vite build && node scripts/e2e-worktree-pr.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, connectPage, pageTargets, writeShim } = require('./e2e-lib.cjs')

const PORT = 9540
const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-pr-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const prFile = path.join(root, 'pr.json')
  const ghLog = path.join(root, 'gh.log')
  const opened = path.join(root, 'opened.txt')
  fs.writeFileSync(path.join(bin, 'fake-gh.js'), [
    `const fs = require('node:fs')`,
    `const args = process.argv.slice(2)`,
    `fs.appendFileSync(${js(ghLog)}, args.join(' ') + '\\n')`,
    `if (args[0] === 'auth') { process.stdout.write('Logged in\\n'); process.exit(0) }`,
    `if (args[0] === 'pr' && args[1] === 'view') {`,
    `  if (!fs.existsSync(${js(prFile)})) { process.stderr.write('no pull requests found for branch "' + args[2] + '"\\n'); process.exit(1) }`,
    `  process.stdout.write(fs.readFileSync(${js(prFile)}, 'utf8')); process.exit(0)`,
    `}`,
    `process.exit(2)`
  ].join('\n'))
  writeShim(bin, 'gh', 'fake-gh.js')
  process.env.PATH = bin + path.delimiter + (process.env.PATH ?? '')
  process.env.SESSIONDECK_E2E_OPENED_URLS_FILE = opened
  delete process.env.SESSIONDECK_E2E_NO_GH
  const repo = path.join(root, 'pr-app')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'remote', 'add', 'origin', 'https://github.com/e2e-owner/pr-app.git')
  const pr = (extra) => fs.writeFileSync(prFile, JSON.stringify({ url: 'https://github.com/e2e-owner/pr-app/pull/7', number: 7, state: 'OPEN', title: 'Add the a file', isDraft: false, statusCheckRollup: [], ...extra }))
  let app
  let page
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`)
    const r = await ev(`window.api.addRepo(${js(repo)})`)
    const wt = (await ev(`window.api.createWorktree({ repoId: ${js(r.id)}, name: 'pr work', agent: 'shell', baseBranch: 'main', source: 'new' })`)).worktree
    await ev(`document.querySelector('[data-mode-switch] [data-mode="code"]')?.click()`)
    await waitFor(() => ev(`!!document.querySelector('[data-worktree-id=${js(wt.id)}]') || null`), 10000, 200)
    const pill = () => ev(`(() => { const n = document.querySelector('[data-worktree-id=${js(wt.id)}] [data-pr-pill]'); return n ? { tone: n.getAttribute('data-pr-pill'), text: n.innerText.trim(), title: n.getAttribute('title') } : null })()`)
    await sleep(1500)
    t.check('no pill while the branch has no PR', (await pill()) === null, js(await pill()))
    t.check('...and gh was asked about the worktree branch', fs.readFileSync(ghLog, 'utf8').includes(`pr view ${wt.branch} --json`), fs.readFileSync(ghLog, 'utf8').slice(-200))

    pr({ statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }] })
    const before = new Set((await pageTargets(PORT)).map((p) => p.id))
    await ev(`window.api.detachChanges(${js(wt.id)})`)
    const target = await waitFor(async () => (await pageTargets(PORT)).find((p) => !before.has(p.id)) ?? null, 15000, 300)
    page = await connectPage(target.webSocketDebuggerUrl)
    const refresh = async () => { await page.click('[aria-label="Refresh changes"]') }
    const line = () => page.evaluate(`document.querySelector('[data-pr-line]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`)
    await waitFor(() => page.evaluate(`!!document.querySelector('[aria-label="Refresh changes"]') || null`), 10000, 200)
    await refresh()
    const failLine = await waitFor(async () => { const l = await line(); return l !== null && l.includes('failing') ? l : null }, 10000, 300)
    t.check('the Changes window shows "PR #7 · Checks failing (lint)"', failLine === 'PR #7 · Checks failing (lint) Open', String(await line()))
    const red = await waitFor(async () => { const p = await pill(); return p !== null && p.tone === 'fail' ? p : null }, 10000, 300)
    t.check('the sidebar row gets a red #7 pill (main pushed it to the window)', red !== null && red.text === '#7', js(await pill()))
    if (process.env.E2E_SHOT_DIR) {
      for (const [name, sender] of [['pr-sidebar', app], ['pr-changes', page]]) {
        const shot = await sender.send('Page.captureScreenshot', { format: 'png' })
        fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, name + '.png'), Buffer.from((shot.result ?? shot).data, 'base64'))
      }
    }
    t.check('...whose tooltip names the PR and the failing check', !!red && red.title.includes('PR #7 · Add the a file') && red.title.includes('Checks failing: lint'))

    pr({ statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }] })
    await refresh()
    const green = await waitFor(async () => { const p = await pill(); return p !== null && p.tone === 'pass' ? p : null }, 10000, 300)
    t.check('passing checks turn it green', green !== null, js(await pill()))
    t.check('...and the line says Checks passing', ((await line()) ?? '').startsWith('PR #7 · Checks passing'))
    pr({ state: 'OPEN', isDraft: true, statusCheckRollup: [{ name: 'lint', status: 'IN_PROGRESS' }] })
    await refresh()
    t.check('running checks on a draft: amber and "(draft)"', (await waitFor(async () => (((await line()) ?? '').startsWith('PR #7 (draft) · Checks running') ? true : null), 10000, 300)) === true && (await pill())?.tone === 'pending')
    pr({ state: 'MERGED' })
    await refresh()
    t.check('a merged PR is violet and says Merged', (await waitFor(async () => ((await pill())?.tone === 'merged' ? true : null), 10000, 300)) === true && ((await line()) ?? '').startsWith('PR #7 · Merged'))

    await page.click('[data-pr-open]')
    const url = await waitFor(() => { try { return fs.readFileSync(opened, 'utf8').trim() || null } catch { return null } }, 5000, 200)
    t.check('Open opens the PR page read from gh', url === 'https://github.com/e2e-owner/pr-app/pull/7', String(url))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (page) page.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
