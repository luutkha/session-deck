// D151 (#27): an accessibility pass in the built app. axe-core (dev dependency, never shipped) scans the main screens
// in Dark and Light: the Ops sidebar with sessions and an open terminal tab, the Hub, every Settings page, the command
// palette, the cost dashboard, the morning brief, Code mode with a worktree and its detached Changes window. Serious
// and critical violations fail the run (listed with the element). Plus: every visible button and link has a name,
// focus is visible (a ring) on Tab, and "reduce motion" turns animations off.
// Run: npx electron-vite build && node scripts/e2e-a11y.cjs   (A11Y_ALL=1 also lists moderate/minor findings)
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { sleep, waitFor, makeChecker, launchApp, connectPage, pageTargets, APP_MOD } = require('./e2e-lib.cjs')

const PORT = 9548
const SHIFT = 8
const js = (v) => JSON.stringify(v)
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

async function scan(page, name) {
  const loaded = await page.evaluate('typeof window.axe')
  if (loaded !== 'object') await page.evaluate(AXE + '; true')
  const result = await page.evaluate(`axe.run(document, { resultTypes: ['violations'], rules: { 'region': { enabled: false } } }).then((r) => r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' :: ' + (n.failureSummary || '').split('\\n').slice(1, 2).join('') + (${process.env.A11Y_HTML === '1'} ? ' :: ' + (n.any.concat(n.all, n.none).flatMap((c) => (c.relatedNodes || []).map((r) => r.html.slice(0, 160)))).slice(0, 3).join(' || ') : '')) })))`)
  const bad = result.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  const all = process.env.A11Y_ALL === '1' ? result : bad
  for (const v of all) console.log(`  [${name}] ${v.impact} ${v.id}: ${v.help}\n      ${v.nodes.join('\n      ')}`)
  return bad
}

async function main() {
  const t = makeChecker()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-a11y-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const repo = path.join(root, 'a11y-app')
  fs.mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  let app
  let detached
  try {
    app = await launchApp({ port: PORT, userData })
    await sleep(1500)
    const ev = (e) => app.evaluate(e)
    const main = { evaluate: ev }
    const key = async (k, code, vk, modifiers = 0) => {
      await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(200)
    }
    const escape = async () => { for (let i = 0; i < 3; i += 1) await key('Escape', 'Escape', 27) }
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'jarvis', 'mcp.json'), 'utf8')).mcpServers.sessiondeck
    const tool = (name, args) => fetch(cfg.url, { method: 'POST', headers: { ...cfg.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json())
    const results = {}
    const record = async (name) => { results[name] = await scan(main, name) }

    const s1 = await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: 'a11y one' })`)
    await ev(`window.api.createSession({ cwd: ${js(root)}, agent: 'shell', name: 'a11y two' })`)
    await ev(`document.querySelector('[data-session-card=${js(s1.id)}]')?.click()`)
    await sleep(1500)

    for (const theme of ['dark', 'light']) {
      await ev(`localStorage.setItem('sessiondeck.theme', ${js(theme)}); true`)
      await ev('location.reload()').catch(() => undefined)
      await sleep(2500)
      await ev(`document.querySelector('[data-session-card=${js(s1.id)}]')?.click()`)
      await sleep(800)
      await record(`ops-${theme}`)
      if (theme === 'dark') {
        await tool('open_dialog', { name: 'settings', page: 'general' })
        for (const page of ['general', 'agents', 'code', 'terminal', 'shortcuts', 'sound', 'automation', 'quota', 'statuses']) {
          await tool('open_dialog', { name: 'settings', page })
          await sleep(700)
          await record(`settings-${page}`)
        }
        await escape()
        await ev('document.activeElement && document.activeElement.blur(); true')
        await key('K', 'KeyK', 75, APP_MOD | SHIFT)
        await waitFor(() => ev('!!document.querySelector("[cmdk-input]") || null'), 3000, 100)
        await record('palette')
        await app.send('Input.insertText', { text: 'cost report' })
        await sleep(300)
        await key('Enter', 'Enter', 13)
        await waitFor(() => ev('!!document.querySelector("[data-cost-dialog]") || null'), 5000, 200)
        await sleep(800)
        await record('cost-dashboard')
        await escape()
        await ev('document.activeElement && document.activeElement.blur(); true')
        await key('K', 'KeyK', 75, APP_MOD | SHIFT)
        await waitFor(() => ev('!!document.querySelector("[cmdk-input]") || null'), 3000, 100)
        await app.send('Input.insertText', { text: 'morning brief' })
        await sleep(300)
        await key('Enter', 'Enter', 13)
        await waitFor(() => ev('!!document.querySelector("[data-morning-brief]") || null'), 5000, 200)
        await record('morning-brief')
        await escape()
      } else {
        await tool('open_dialog', { name: 'settings', page: 'general' })
        await sleep(700)
        await record('settings-general-light')
        await escape()
      }
    }
    await ev(`localStorage.setItem('sessiondeck.theme', 'dark'); true`)

    // Code mode with a worktree, and the detached Changes window.
    const r = await ev(`window.api.addRepo(${js(repo)})`)
    await ev(`window.api.updateSettings({ code: { worktreesRoot: ${js(path.join(root, 'wt'))} } })`)
    const wt = (await ev(`window.api.createWorktree({ repoId: ${js(r.id)}, name: 'a11y work', agent: 'shell', baseBranch: 'main', source: 'new' })`)).worktree
    fs.appendFileSync(path.join(wt.path, 'a.txt'), 'three\n')
    await ev(`document.querySelector('[data-mode-switch] [data-mode="code"]')?.click()`)
    await sleep(1500)
    await record('code-mode')
    const before = new Set((await pageTargets(PORT)).map((p) => p.id))
    await ev(`window.api.detachChanges(${js(wt.id)})`)
    const target = await waitFor(async () => (await pageTargets(PORT)).find((p) => !before.has(p.id)) ?? null, 15000, 300)
    detached = await connectPage(target.webSocketDebuggerUrl)
    await waitFor(() => detached.evaluate(`!!document.querySelector('[data-change-path]') || null`), 15000, 300)
    await detached.click('[data-change-path="a.txt"]')
    await sleep(800)
    results['changes-window'] = await scan(detached, 'changes-window')

    for (const [name, bad] of Object.entries(results)) {
      t.check(`${name}: no serious or critical axe findings`, bad.length === 0, bad.map((v) => `${v.id} (${v.nodes.length})`).join(', '))
    }

    // Focus is visible: Tab onto the first sidebar button and read its outline / ring.
    await ev(`document.querySelector('[data-mode-switch] [data-mode="ops"]')?.click()`)
    await sleep(800)
    // Keyboard focus from the mode switch to the next control (Tab), so :focus-visible applies.
    await ev(`document.querySelector('[data-mode-switch] [data-mode="ops"]').focus(); true`)
    await key('Tab', 'Tab', 9)
    const ring = await ev(`(() => { const n = document.activeElement; if (!n || n === document.body) return null; const st = getComputedStyle(n); return { tag: n.tagName, label: n.getAttribute('aria-label') || n.innerText.slice(0, 30), outline: st.outlineStyle + ' ' + st.outlineWidth, shadow: st.boxShadow } })()`)
    t.check('Tab moves focus to a control with a visible ring', !!ring && ((/^(solid|auto)/.test(ring.outline) && !ring.outline.endsWith(' 0px')) || (ring.shadow !== 'none' && ring.shadow !== '')), js(ring))

    // Every visible button / link / menu item has an accessible name (also outside dialogs).
    const unnamed = await ev(`[...document.querySelectorAll('button, a[href], [role=button], [role=tab], [role=menuitem]')].filter((n) => n.offsetParent !== null).filter((n) => !(n.getAttribute('aria-label') || n.getAttribute('aria-labelledby') || n.getAttribute('title') || n.innerText.trim())).map((n) => n.outerHTML.slice(0, 120))`)
    t.check('every visible button and tab has a name', unnamed.length === 0, unnamed.slice(0, 5).join(' | '))

    // Reduced motion: the OS preference turns animations off.
    await app.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await sleep(400)
    const anim = await ev(`(() => { const probe = document.createElement('div'); probe.className = 'animate-spin'; document.body.appendChild(probe); const st = getComputedStyle(probe); const r = { name: st.animationName, duration: st.animationDuration }; probe.remove(); return r })()`)
    t.check('with "reduce motion" on, animations are turned off', anim.name === 'none' || anim.duration === '0s' || parseFloat(anim.duration) <= 0.01, js(anim))
  } catch (error) {
    t.check('no unexpected error', false, String((error && error.stack) || error))
  } finally {
    if (detached) detached.close()
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
