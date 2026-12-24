// D123: on macOS/Linux, closing a session (and quitting the app) stops EVERY process the session started, not only
// the shell's process group: a background job (`sleep &`, its own group in an interactive shell), a `setsid` child
// (its own session) and the foreground job. Before D123 the first two survived a close. Windows is covered by
// taskkill /T (e2e-busy-close.cjs); this suite prints SKIP there. Run: npx electron-vite build && node scripts/e2e-tree-kill.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, execSync } = require('node:child_process')
const { sleep, waitFor, strip, makeChecker, launchApp } = require('./e2e-lib.cjs')

const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })

/** Pids of `sleep <secs>` processes for the given markers. */
function sleepers(marks) {
  const out = execSync(`pgrep -f 'sleep (${marks.join('|')})$' || true`, { encoding: 'utf8' })
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}

async function main() {
  if (process.platform === 'win32') {
    console.log('SKIP  Windows stops the tree with taskkill /T (see e2e-busy-close.cjs)')
    return
  }
  const t = makeChecker()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-treekill-')))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', 'commit', '-q', '--allow-empty', '-m', 'init')
  const base = 700 + Math.floor(Math.random() * 200)
  const marksFor = (k) => [base * 10 + k * 3 + 1, base * 10 + k * 3 + 2, base * 10 + k * 3 + 3].map(String)

  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  try {
    app = await launchApp({ port: 9476, userData })
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`)
    const added = await ev(`window.api.addRepo(${js(repo)})`)

    /** A Shell session running a background job, a setsid child and a foreground job; returns its id once all three run. */
    const busyShell = async (k) => {
      const [bg, own, fg] = marksFor(k)
      const created = await ev(`window.api.createWorktree({ repoId: ${js(added.id)}, name: 'kill ${k}', baseBranch: 'main', agent: 'shell' })`)
      const id = created.session.id
      await waitFor(async () => strip((await ev(`window.api.ptyReplay(${js(id)})`)).data).trim().length > 0 || null, 15000, 250)
      await sleep(800)
      // perl's setsid() makes the third a new session on macOS too (no setsid(1) there).
      const line = `sleep ${bg} & perl -e 'use POSIX; setsid(); exec "sleep", "${own}"' & sleep ${fg}`
      await ev(`window.api.ptyWrite(${js(id)}, ${js(line)})`)
      await sleep(300)
      await ev(`window.api.ptyWrite(${js(id)}, '\\r')`)
      const running = await waitFor(() => (sleepers([bg, own, fg]).length === 3 ? true : null), 8000, 200)
      return { id, marks: [bg, own, fg], running: running === true }
    }

    const closed = await busyShell(1)
    t.check('session 1 runs a background job, a setsid child and a foreground job', closed.running, sleepers(closed.marks).join(','))
    await ev(`window.api.closeSession(${js(closed.id)})`)
    const goneAfterClose = await waitFor(() => (sleepers(closed.marks).length === 0 ? true : null), 6000, 200)
    t.check('closing it stops all three', goneAfterClose === true, `left: ${sleepers(closed.marks).join(',') || 'none'}`)

    const quitting = await busyShell(2)
    t.check('session 2 runs the same three', quitting.running)
    await ev('window.api.quitApp()').catch(() => undefined)
    const goneAfterQuit = await waitFor(() => (sleepers(quitting.marks).length === 0 ? true : null), 10000, 250)
    t.check('quitting the app stops all three of a running session', goneAfterQuit === true, `left: ${sleepers(quitting.marks).join(',') || 'none'}`)
  } catch (error) {
    t.check('no unexpected error', false, String(error && error.stack ? error.stack.split('\n')[0] : error))
  } finally {
    if (app) app.kill()
    try { execSync(`pkill -f 'sleep (${[...marksFor(1), ...marksFor(2)].join('|')})$'`) } catch { /* none left */ }
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
