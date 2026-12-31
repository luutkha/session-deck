// D151 (#21): Jarvis asks before acting on more than N sessions. Over the real MCP endpoint with Shell sessions:
// bulk_action on 3 sessions shows the in-app Yes/No naming them; No changes nothing; Yes marks them; one session never
// asks; broadcast_prompt asks too; Settings > Agents "More than 3" lets 3 pass without asking and "Never ask" turns it
// off (real clicks on the select).
// Run: npx electron-vite build && node scripts/e2e-bulk-confirm.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sleep, waitFor, makeChecker, launchApp } = require('./e2e-lib.cjs')

const PORT = 9544
const js = (v) => JSON.stringify(v)

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-bulkconfirm-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  let app
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1200)
    const ev = (e) => app.evaluate(e)
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
    let rpc = 0
    const call = (name, args) => fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json()).then((r) => r.result?.content?.[0]?.text ?? JSON.stringify(r))
    const dialog = () => ev(`document.querySelector('[role=alertdialog]')?.innerText ?? null`)
    const press = (label) => ev(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.innerText.trim() === ${js(label)})?.click()`)
    const ids = []
    for (const name of ['one', 'two', 'three']) ids.push((await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: ${js('bulk ' + name)} })`)).id)
    await sleep(1500)
    const unread = async () => (await ev('window.api.getStore()')).runtime.filter((r) => ids.includes(r.sessionId) && r.attention === 'unread').length

    let pending = call('bulk_action', { action: 'mark_unread', sessions: ['bulk one', 'bulk two', 'bulk three'] })
    const asked = await waitFor(dialog, 8000, 200)
    t.check('a bulk action on 3 sessions shows a Yes/No first', !!asked && asked.includes('Jarvis: mark unread 3 sessions'), String(asked))
    t.check('...naming the sessions and where the rule is set', !!asked && asked.includes('“bulk one”, “bulk two”, “bulk three”') && asked.includes('Settings > Agents'))
    await press('Cancel')
    const no = await pending
    t.check('No changes nothing', no.includes('did not allow mark unread on 3 sessions') && (await unread()) === 0, no)

    pending = call('bulk_action', { action: 'mark_unread', sessions: ['bulk one', 'bulk two', 'bulk three'] })
    await waitFor(dialog, 8000, 200)
    await press('Go ahead')
    const yes = await pending
    t.check('Go ahead runs it on every session', yes.startsWith('mark_unread on 3 session(s)') && (await waitFor(async () => ((await unread()) === 3 ? true : null), 5000, 200)) === true, yes.slice(0, 120))

    const single = await call('bulk_action', { action: 'mark_read', sessions: ['bulk one'] })
    t.check('one session never asks', single.startsWith('mark_read on 1 session(s)') && (await dialog()) === null, single.slice(0, 80))

    pending = call('broadcast_prompt', { sessions: ['bulk one', 'bulk two'], text: 'echo hi' })
    const askedBroadcast = await waitFor(dialog, 8000, 200)
    t.check('broadcast_prompt to 2 sessions asks too', !!askedBroadcast && askedBroadcast.includes('send a prompt to 2 sessions'), String(askedBroadcast))
    await press('Cancel')
    await pending

    // Settings > Agents: More than 3, then Never ask (real select changes).
    await call('open_dialog', { name: 'settings', page: 'agents' })
    await waitFor(() => ev(`!!document.querySelector('[data-bulk-confirm]') || null`), 8000, 200)
    t.check('Settings > Agents shows "More than 1" by default', (await ev(`document.querySelector('[data-bulk-confirm]').selectedOptions[0].text`)) === 'More than 1')
    const choose = (value) => ev(`(() => { const s = document.querySelector('[data-bulk-confirm]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, ${js(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
    await choose('3')
    await waitFor(async () => ((await ev('window.api.getStore()')).data.settings.jarvis.bulkConfirmOver === 3 ? true : null), 5000, 200)
    const three = await call('bulk_action', { action: 'mark_read', sessions: ['bulk one', 'bulk two', 'bulk three'] })
    t.check('with "More than 3", 3 sessions pass without asking', three.startsWith('mark_read on 3 session(s)') && (await dialog()) === null, three.slice(0, 80))
    await choose('0')
    await waitFor(async () => ((await ev('window.api.getStore()')).data.settings.jarvis.bulkConfirmOver === 0 ? true : null), 5000, 200)
    const never = await call('bulk_action', { action: 'mark_unread', which: 'all' })
    t.check('"Never ask" turns the question off', never.startsWith('mark_unread on') && (await dialog()) === null, never.slice(0, 80))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
