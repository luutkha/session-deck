// D151 (D92 phase 2): a status for the extra agent CLIs, read from the terminal. Fake `codex` and `grok` CLIs first on
// PATH (never the real ones): a prompt typed into the Codex session makes it "working", its output going quiet makes it
// "finished" with a bell (it is not on screen) and a timeline turn holding the prompt; output with no prompt is not a
// turn; Grok reopens with --continue (checked against the real grok --help).
// Run: npx electron-vite build && node scripts/e2e-cli-activity.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, writeShim } = require('./e2e-lib.cjs')

const PORT = 9549
const js = (v) => JSON.stringify(v)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-cliact-')))
  const userData = path.join(root, 'userdata')
  const bin = path.join(root, 'bin')
  fs.mkdirSync(userData)
  fs.mkdirSync(bin)
  const argvLog = path.join(root, 'argv.log')
  // A fake agent: a prompt line -> 2 s of "thinking" output every 200 ms, then an answer and a new prompt; idle = silent.
  const agent = [
    `const fs = require('node:fs')`,
    `fs.appendFileSync(${js(argvLog)}, process.argv.slice(2).join(' ') + '\\n')`,
    `process.stdout.write('fake agent ready\\r\\n> ')`,
    `let line = ''`,
    `process.stdin.setRawMode?.(true)`,
    `process.stdin.on('data', (d) => { for (const ch of d.toString()) { if (ch === '\\r') { const p = line; line = ''; process.stdout.write('\\r\\n'); let n = 0; const iv = setInterval(() => { process.stdout.write('.'); if (++n >= 10) { clearInterval(iv); process.stdout.write('\\r\\nanswer to ' + p + '\\r\\n> ') } }, 200) } else { line += ch; process.stdout.write(ch) } } })`,
    `setInterval(() => {}, 1 << 30)`
  ].join('\n')
  fs.writeFileSync(path.join(bin, 'fake-agent.js'), agent)
  writeShim(bin, 'codex', 'fake-agent.js')
  writeShim(bin, 'grok', 'fake-agent.js')
  process.env.PATH = bin + path.delimiter + (process.env.PATH ?? '')
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (e) => app.evaluate(e)
    const codex = await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', cliAgent: 'codex', name: 'fake codex' })`)
    const other = await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: 'plain shell' })`)
    await ev(`document.querySelector('[data-session-card=${js(other.id)}]')?.click()`)
    await waitFor(async () => ((await ev(`window.api.ptyReplay(${js(codex.id)})`)).data.includes('fake agent ready') ? true : null), 15000, 300)
    await sleep(800)
    const rt = async () => (await ev('window.api.getStore()')).runtime.find((r) => r.sessionId === codex.id) ?? {}
    t.check('a fresh agent with no prompt has no turn yet', ((await rt()).activity ?? null) === null)

    for (const ch of 'fix the login bug') await ev(`window.api.ptyWrite(${js(codex.id)}, ${js(ch)})`)
    await ev(`window.api.ptyWrite(${js(codex.id)}, '\\r')`)
    const working = await waitFor(async () => ((await rt()).activity === 'working' ? true : null), 5000, 100)
    t.check('typing a prompt and Enter makes it "working" while it prints', working === true, js(await rt()))
    const finished = await waitFor(async () => ((await rt()).activity === 'finished' ? true : null), 15000, 300)
    t.check('its output going quiet makes it "finished"', finished === true, js(await rt()))
    t.check('...with a bell, since it is not on screen', (await rt()).attention === 'done', js(await rt()))
    const turns = await ev(`window.api.getTimeline(${js(codex.id)})`)
    t.check('the timeline has the turn with its prompt', turns.length === 1 && turns[0].prompt === 'fix the login bug' && turns[0].end === 'finished', js(turns))

    // Output without a prompt is not a turn.
    await ev(`window.api.clearAttention(${js(codex.id)})`)
    await ev(`window.api.ptyWrite(${js(codex.id)}, '\\r')`)
    await sleep(4000)
    t.check('an empty Enter starts no turn', (await ev(`window.api.getTimeline(${js(codex.id)})`)).length === 1)

    // Grok: reopening continues the folder's last conversation.
    const grok = await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', cliAgent: 'grok', name: 'fake grok' })`)
    await waitFor(async () => ((await ev(`window.api.ptyReplay(${js(grok.id)})`)).data.includes('fake agent ready') ? true : null), 15000, 300)
    await ev(`window.api.closeSession(${js(grok.id)})`)
    await sleep(1500)
    await ev(`window.api.reopenSession(${js(grok.id)})`)
    await waitFor(() => (fs.readFileSync(argvLog, 'utf8').trim().split('\n').filter((l) => l.includes('bypassPermissions')).length >= 2 ? true : null), 15000, 300)
    const grokRuns = fs.readFileSync(argvLog, 'utf8').trim().split('\n').filter((l) => l.includes('bypassPermissions'))
    t.check('Grok starts fresh the first time', grokRuns[0] === '--permission-mode bypassPermissions', js(grokRuns))
    t.check('...and reopens with --continue', grokRuns[1] === '--permission-mode bypassPermissions --continue', js(grokRuns))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
