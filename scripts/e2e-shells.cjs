// D123: Code-mode Shell sessions run this system's own shell. On macOS/Linux the default ('system') is the login
// shell, an explicit zsh/bash choice runs that shell, a Windows-only choice falls back to the default, and
// Settings > Code lists only the shells this system has. On Windows the default is PowerShell. Run:
// npx electron-vite build && node scripts/e2e-shells.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, strip, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9531 // 9471 belongs to e2e-office
const js = (v) => JSON.stringify(v)
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const WIN = process.platform === 'win32'

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-shells-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const repo = path.join(root, 'shop')
  fs.mkdirSync(repo)
  git(root, 'init', '-q', '-b', 'main', repo)
  git(repo, 'config', 'user.name', 'e2e')
  git(repo, 'config', 'user.email', 'e2e@example.com')
  fs.writeFileSync(path.join(repo, 'README.md'), '# Shop\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')

  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (expr) => app.evaluate(expr)
    const store = async () => (await ev('window.api.getStore()')).data
    const screen = async (id) => strip((await ev(`window.api.ptyReplay(${js(id)})`)).data)

    /** Starts a Shell session in a new worktree, asks the shell its own name, returns what it printed. */
    let n = 0
    const askShell = async () => {
      n += 1
      const added = n === 1 ? await ev(`window.api.addRepo(${js(repo)})`) : (await store()).repos[0]
      const created = await ev(`window.api.createWorktree({ repoId: ${js(added.id)}, name: 'shell ${n}', baseBranch: 'main', agent: 'shell' })`)
      const id = created.session.id
      await waitFor(async () => (await screen(id)).trim().length > 0 || null, 15000, 250)
      await sleep(800)
      const marker = `SDMARK${n}`
      // POSIX: $0 is the shell's name (a login shell prints "-zsh"); PowerShell: its edition.
      const probe = WIN ? `echo "${marker}=$($PSVersionTable.PSEdition)"` : `echo "${marker}=$0"`
      await ev(`window.api.ptyWrite(${js(id)}, ${js(probe)})`)
      await sleep(300)
      await ev(`window.api.ptyWrite(${js(id)}, '\\r')`)
      const line = await waitFor(async () => {
        const text = await screen(id)
        const found = [...text.matchAll(new RegExp(`${marker}=(\\S+)`, 'g'))].map((m) => m[1])
        return found.find((v) => !v.includes('$')) ?? null
      }, 15000, 300)
      return { id, value: line }
    }

    // updateSettings answers with the full resolved settings; a no-op patch reads them.
    const settings = await ev('window.api.updateSettings({ code: { autoTrustWorktrees: false } })')
    const stored = settings?.code?.shell
    t.check('the default shell setting is "system"', stored === 'system', String(stored))

    const first = await askShell()
    if (WIN) {
      t.check('Windows: the default Shell session runs PowerShell', first.value !== null, String(first.value))
    } else {
      const login = path.basename(process.env.SHELL || (process.platform === 'darwin' ? 'zsh' : 'bash'))
      t.check(`the default Shell session runs the login shell (${login})`, first.value !== null && first.value.replace(/^-/, '').endsWith(login), String(first.value))

      await ev(`window.api.updateSettings({ code: { shell: 'bash' } })`)
      const second = await askShell()
      t.check('choosing bash runs bash', second.value !== null && second.value.replace(/^-/, '').endsWith('bash'), String(second.value))

      // A Windows-only choice saved on this system falls back to the default instead of failing to start.
      await ev(`window.api.updateSettings({ code: { shell: 'powershell' } })`)
      const third = await askShell()
      t.check('a saved PowerShell 5 choice falls back to the login shell', third.value !== null && third.value.replace(/^-/, '').endsWith(login), String(third.value))
      await ev(`window.api.updateSettings({ code: { shell: 'system' } })`)
    }

    // ---- Settings > Code lists this system's shells
    await ev(`(() => { const n = [...document.querySelectorAll('[aria-label="Settings"]')].find((x) => x.getBoundingClientRect().width > 0); n && n.click() })()`)
    await waitFor(() => ev(`[...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes('Settings')) || null`), 6000, 200)
    await ev(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].find((x) => x.innerText.includes('Settings')); const n = d && [...d.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Code'); n && n.click() })()`)
    await waitFor(() => ev(`!!document.querySelector('#code-shell') || null`), 6000, 200)
    const trigger = await ev(`document.querySelector('#code-shell')?.innerText.trim()`)
    t.check('the Shell picker shows the system default', typeof trigger === 'string' && trigger.startsWith('System default'), String(trigger))
    await ev(`(() => { const n = document.querySelector('#code-shell'); n.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); })()`)
    const options = await waitFor(async () => {
      const list = await ev(`[...document.querySelectorAll('[role="option"]')].map((o) => o.innerText.trim())`)
      return list.length > 0 ? list : null
    }, 4000, 150)
    const expected = WIN
      ? ['System default (PowerShell)', 'PowerShell', 'PowerShell 7', 'Command Prompt']
      : ['System default (your login shell)', 'zsh', 'bash', 'fish', 'PowerShell 7']
    t.check('the picker lists exactly this system\'s shells', js(options) === js(expected), js(options))
  } catch (error) {
    t.check('no unexpected error', false, error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : String(error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
