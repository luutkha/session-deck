// D151 (#3): "Ask to review" and "Ask to fix" in the built app's detached Changes window, by real clicks. A worktree
// holds a fake Claude CLI (first on PATH; it records what is typed into it, never the real CLI or ~/.claude) and a
// Shell session. The window's "Send to" picker offers only the agent session; Ask to review types a review prompt that
// lists the changed files; Ask to fix on a hunk opens a dialog and types the hunk with the note; a picked session
// is remembered (unit-tested).
// Run: npx electron-vite build && node scripts/e2e-ask-agent.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, connectPage, pageTargets, writeShim } = require('./e2e-lib.cjs')

const PORT = 9539
const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-ask-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const typed = path.join(root, 'typed.txt')
  fs.writeFileSync(path.join(bin, 'fake-claude.js'), [
    `const fs = require('node:fs')`,
    `process.stdout.write('fake claude ready\\r\\n> ')`,
    `process.stdin.on('data', (d) => fs.appendFileSync(${js(typed)}, d))`,
    `process.stdin.resume()`,
    `setInterval(() => {}, 1 << 30)`
  ].join('\n'))
  writeShim(bin, 'claude', 'fake-claude.js')
  process.env.PATH = bin + path.delimiter + (process.env.PATH ?? '')
  const repo = path.join(root, 'ask-app')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'calc.js'), 'function add(a, b) {\n  return a + b\n}\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  let app
  let page
  const typedText = () => { try { return fs.readFileSync(typed, 'utf8') } catch { return '' } }
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))}, autoAnswerTrust: false } })`).catch(() => undefined)
    const r = await ev(`window.api.addRepo(${js(repo)})`)
    const created = await ev(`window.api.createWorktree({ repoId: ${js(r.id)}, name: 'ask work', agent: 'claude', baseBranch: 'main', source: 'new' })`)
    const wt = created.worktree
    const shell = await ev(`window.api.createSession({ cwd: ${js(wt.path)}, agent: 'shell', worktreeId: ${js(wt.id)}, name: 'ask shell' })`)
    await ev(`window.api.renameSession(${js(created.session.id)}, 'Fake Claude')`)
    fs.writeFileSync(path.join(wt.path, 'calc.js'), 'function add(a, b) {\n  return a - b\n}\n')
    fs.writeFileSync(path.join(wt.path, 'notes.md'), '# notes\n')
    await waitFor(async () => ((await ev(`window.api.ptyReplay(${js(created.session.id)})`)).data.includes('fake claude ready') ? true : null), 15000, 300)

    const before = new Set((await pageTargets(PORT)).map((p) => p.id))
    await ev(`window.api.detachChanges(${js(wt.id)})`)
    const target = await waitFor(async () => (await pageTargets(PORT)).find((p) => !before.has(p.id)) ?? null, 15000, 300)
    page = await connectPage(target.webSocketDebuggerUrl)
    const pv = (e) => page.evaluate(e)
    const options = await waitFor(async () => { const o = await pv(`[...document.querySelectorAll('[data-changes-target] option')].map((n) => n.textContent)`); return o.length > 0 ? o : null }, 10000, 300)
    t.check('the window offers the agent session to send to (not the Shell)', js(options) === js(['Fake Claude']), js(options))
    void shell

    await page.click('[data-ask-review]')
    const review = await waitFor(() => (typedText().includes('Do not change any files yet.') ? typedText() : null), 20000, 300)
    t.check('Ask to review types a review prompt into the session', review !== null, typedText().slice(0, 200))
    t.check('...that lists the changed files and the base', !!review && review.includes('calc.js (modified, +1 -1)') && review.includes('notes.md') && review.includes('compared with main'))
    const notice = await waitFor(() => pv(`document.querySelector('[data-ask-notice]')?.innerText ?? null`), 30000, 300)
    t.check('the window says it was typed in', !!notice && /"Fake Claude"/.test(notice) && !notice.includes('read_screen'), String(notice))
    // Review one file: the file button (the split layout always has a file open).
    fs.writeFileSync(typed, '')
    await page.click('[data-ask-review-file]')
    const one = await waitFor(() => (typedText().includes('Review my changes to ') ? typedText() : null), 20000, 300)
    t.check('Review this file types a prompt for the open file only', one !== null && !one.includes('Changed files ('), typedText().slice(0, 160))

    // Ask to fix one hunk of calc.js.
    fs.writeFileSync(typed, '')
    await page.click('[data-changes-list] [data-change-path="calc.js"]')
    await waitFor(() => pv(`document.querySelector('[data-fix-hunk]') ? true : null`), 8000, 200)
    await page.click('[data-fix-hunk]')
    await waitFor(() => pv(`document.querySelector('[data-fix-dialog]') ? true : null`), 5000, 150)
    t.check('Ask to fix opens a dialog naming the session', (await pv(`document.querySelector('[data-fix-dialog]').innerText`)).includes('Fake Claude gets the block of calc.js'))
    await page.click('[data-fix-instruction]')
    await page.type('it must add, not subtract')
    await page.click('[data-fix-send]')
    t.check('the dialog closes at once on Send', (await waitFor(() => pv(`document.querySelector('[data-fix-dialog]') ? null : true`), 2000, 100)) === true)
    const fix = await waitFor(() => (typedText().includes('Change it: it must add, not subtract') ? typedText() : null), 20000, 300)
    t.check('Ask to fix types the hunk and the note into the session', fix !== null, typedText().slice(0, 300))
    t.check('...with the hunk lines', !!fix && fix.includes('-  return a + b') && fix.includes('+  return a - b') && fix.includes('In calc.js'))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (page) page.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
