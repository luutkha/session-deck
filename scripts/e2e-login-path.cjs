// D123: an app opened from the macOS Dock/Finder starts with PATH=/usr/bin:/bin:/usr/sbin:/sbin and used to find
// none of the tools a user installed with Homebrew/nvm (claude, gh, node). The app now asks the login shell for its
// PATH at startup. This launches the built app with exactly that minimal PATH and checks Settings > Diagnostics
// finds the tools the login shell can see, and that SESSIONDECK_SKIP_LOGIN_PATH really turns it off.
// macOS/Linux only (on Windows it prints SKIP). Run: npx electron-vite build && node scripts/e2e-login-path.cjs
const { execFileSync } = require('node:child_process')
const { makeChecker, launchApp, sleep } = require('./e2e-lib.cjs')

const DOCK_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

/** Tools the login shell finds outside the minimal PATH (e.g. /opt/homebrew/bin/gh). */
function loginOnlyTools() {
  const shell = process.env.SHELL || '/bin/zsh'
  const found = []
  for (const name of ['claude', 'gh', 'node', 'opencode']) {
    try {
      const where = execFileSync(shell, ['-ilc', `command -v ${name}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim().split('\n').pop()
      if (where && where.startsWith('/') && !DOCK_PATH.split(':').some((dir) => where.startsWith(dir + '/'))) found.push({ name, where })
    } catch { /* not installed */ }
  }
  return found
}

async function diagnosticsWith(env, port) {
  const saved = { ...process.env }
  Object.assign(process.env, env)
  if (env.SESSIONDECK_SKIP_LOGIN_PATH === undefined) delete process.env.SESSIONDECK_SKIP_LOGIN_PATH
  let app
  try {
    app = await launchApp({ port })
    await sleep(800)
    return await app.evaluate('window.api.getDiagnostics()')
  } finally {
    if (app) app.kill()
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  }
}

async function main() {
  if (process.platform === 'win32') {
    console.log('SKIP  Windows apps inherit the user PATH; the login-shell PATH is macOS/Linux only')
    return
  }
  const t = makeChecker()
  const tools = loginOnlyTools()
  t.check('the login shell finds at least one tool outside the Dock PATH', tools.length > 0, tools.map((x) => x.name).join(', '))
  try {
    const report = await diagnosticsWith({ PATH: DOCK_PATH }, 9473)
    for (const tool of tools) {
      const row = report.tools.find((r) => r.name === tool.name)
      t.check(`with the Dock PATH, Diagnostics finds ${tool.name}`, !!row && row.found === true, JSON.stringify(row))
    }
    const skipped = await diagnosticsWith({ PATH: DOCK_PATH, SESSIONDECK_SKIP_LOGIN_PATH: '1' }, 9474)
    const first = tools[0]
    const row = first && skipped.tools.find((r) => r.name === first.name)
    t.check(`SESSIONDECK_SKIP_LOGIN_PATH=1 keeps the Dock PATH (${first && first.name} not found)`, !!row && row.found !== true, JSON.stringify(row))
  } catch (error) {
    t.check('no unexpected error', false, String(error && error.stack ? error.stack.split('\n')[0] : error))
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
