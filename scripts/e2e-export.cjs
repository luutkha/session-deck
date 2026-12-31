// D151 (#17): Export conversation as Markdown / HTML from the palette, in the built app. A fake Claude CLI (first on
// PATH) and CLAUDE_CONFIG_DIR in a temp folder holding the session's transcript (never the real ~/.claude); the save
// dialog is replaced by SESSIONDECK_E2E_EXPORT_DIR. Real key presses open the palette and pick the items; the files
// hold the messages (HTML escaped, no script); a toast says where it was saved; a session with no saved conversation
// gets a readable error toast; a Shell session is not offered the export.
// Run: npx electron-vite build && node scripts/e2e-export.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp, writeShim, APP_MOD } = require('./e2e-lib.cjs')

const PORT = 9541
const CTRL = 2
const js = (v) => JSON.stringify(v)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-export-')))
  const userData = path.join(root, 'userdata')
  const claudeDir = path.join(root, 'claude-config')
  const out = path.join(root, 'exports')
  const bin = path.join(root, 'bin')
  const work = path.join(root, 'work')
  for (const d of [userData, claudeDir, out, bin, work]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(bin, 'fake-claude.js'), "process.stdout.write('fake claude ready\\r\\n> ')\nprocess.stdin.resume()\nsetInterval(() => {}, 1 << 30)\n")
  writeShim(bin, 'claude', 'fake-claude.js')
  process.env.PATH = bin + path.delimiter + (process.env.PATH ?? '')
  process.env.CLAUDE_CONFIG_DIR = claudeDir
  process.env.SESSIONDECK_E2E_EXPORT_DIR = out
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1000)
    const ev = (e) => app.evaluate(e)
    const key = async (k, code, vk, modifiers = 0) => {
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    }
    const palette = async (query) => {
      await ev('document.activeElement && document.activeElement.blur(); true')
      await key('k', 'KeyK', 75, APP_MOD)
      await waitFor(() => ev('!!document.querySelector("[cmdk-input]") || null'), 3000, 100)
      await app.send('Input.insertText', { text: query })
      await sleep(400)
      return ev('[...document.querySelectorAll("[cmdk-item]")].map((n) => n.innerText.replace(/\\s+/g, " ").trim())')
    }
    const toast = () => ev(`(() => { const n = [...document.querySelectorAll('[data-toast]')].pop(); return n ? { kind: n.getAttribute('data-toast'), text: n.innerText.trim() } : null })()`)
    const open = async (id) => { await ev(`document.querySelector('[data-session-card=${js(id)}]')?.click()`); await sleep(600) }

    const s = await ev(`window.api.createSession({ cwd: ${js(work)}, agent: 'claude', name: 'Export me <b>' })`)
    const claudeId = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((x) => x.id === s.id)?.claudeSessionId ?? null, 10000, 300)
    t.check('the Claude session has a conversation id', typeof claudeId === 'string')
    const proj = path.join(claudeDir, 'projects', 'work')
    fs.mkdirSync(proj, { recursive: true })
    const line = (type, content, at) => JSON.stringify({ type, timestamp: at, message: { role: type, content } })
    fs.writeFileSync(path.join(proj, claudeId + '.jsonl'), [
      line('user', 'Please explain the <script>alert(1)</script> bug', '2026-12-28T09:00:00Z'),
      line('assistant', [{ type: 'text', text: 'It is **this**:\n\n```js\nif (a < b) run()\n```' }, { type: 'tool_use', name: 'Read', input: {} }], '2026-12-28T09:01:00Z'),
      line('user', 'thanks', '2026-12-28T09:02:00Z')
    ].join('\n') + '\n')

    await open(s.id)
    const items = await palette('Export conversation')
    t.check('the palette offers both exports for the session on screen', items.some((i) => i.includes('Export conversation as Markdown')) && items.some((i) => i.includes('Export conversation as HTML')), items.join(' | '))
    await key('Escape', 'Escape', 27)
    await sleep(300)

    await palette('Export conversation as Markdown')
    await key('Enter', 'Enter', 13)
    const md = await waitFor(() => fs.readdirSync(out).find((f) => f.endsWith('.md')) ?? null, 10000, 200)
    t.check('Markdown is saved with a name from the session', !!md && md.startsWith('Export me b '), String(md))
    const mdText = md ? fs.readFileSync(path.join(out, md), 'utf8') : ''
    t.check('...holding every text message with who said it', mdText.includes('### You') && mdText.includes('Please explain') && mdText.includes('### Claude') && mdText.includes('if (a < b) run()') && mdText.includes('thanks'))
    const okToast = await waitFor(async () => { const x = await toast(); return x && x.kind === 'ok' ? x : null }, 5000, 200)
    t.check('a toast says where it was saved, with a reveal button', !!okToast && okToast.text.includes(`Saved to ${path.join(out, md ?? '')}`) && (await ev(`!!document.querySelector('[data-toast-action]')`)), js(okToast))

    await open(s.id)
    await palette('Export conversation as HTML')
    await key('Enter', 'Enter', 13)
    const html = await waitFor(() => fs.readdirSync(out).find((f) => f.endsWith('.html')) ?? null, 10000, 200)
    const htmlText = html ? fs.readFileSync(path.join(out, html), 'utf8') : ''
    t.check('HTML is saved as a web page', htmlText.startsWith('<!doctype html>') && htmlText.includes('<strong>this</strong>'))
    t.check('...with the user\'s raw HTML escaped and no script tag', !htmlText.includes('<script>') && htmlText.includes('&lt;script&gt;'))
    t.check('...and the session name escaped in the title', htmlText.includes('<title>Export me &lt;b&gt;</title>'))

    // No saved conversation: a readable error.
    const empty = await ev(`window.api.createSession({ cwd: ${js(work)}, agent: 'claude', name: 'Nothing yet' })`)
    await open(empty.id)
    await palette('Export conversation as Markdown')
    await key('Enter', 'Enter', 13)
    const err = await waitFor(async () => { const x = await toast(); return x && x.kind === 'error' ? x : null }, 8000, 200)
    t.check('a session with no saved conversation gets an error toast', !!err && err.text.includes('no saved conversation yet'), js(err))

    const shell = await ev(`window.api.createSession({ cwd: ${js(work)}, agent: 'shell', name: 'plain shell' })`)
    await open(shell.id)
    const shellItems = await palette('Export conversation')
    t.check('a Shell session is not offered the export', !shellItems.some((i) => i.includes('Export conversation as')), shellItems.join(' | '))
    await key('Escape', 'Escape', 27)
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
