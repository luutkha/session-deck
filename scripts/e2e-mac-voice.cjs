// D123 (macOS): Jarvis voice input with the bundled helper (build/mac-voice/sd-listen, Apple's on-device recognizer).
// macOS `say` writes a WAV of a sentence; the app reads it instead of the microphone (SESSIONDECK_VOICE_WAV seam);
// the mic button must show what was heard and log it as a voice command. A silent WAV must give "Nothing was
// understood", a missing file a readable error. Jarvis runs on the user's signed-in Claude (OpenCode is not needed);
// the sentence is a harmless question, so one short Jarvis turn is spent.
// SKIP on Windows/Linux (Windows: e2e-jarvis-voice.cjs). Run: npm run build:mac-voice && npx electron-vite build && node scripts/e2e-mac-voice.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { ROOT, sleep, strip, waitFor, makeChecker, launchApp, APP_MOD } = require('./e2e-lib.cjs')

const CTRL = 2
const SHIFT = 8
const SENTENCE = 'what time is it'

async function main() {
  if (process.platform !== 'darwin') {
    console.log('SKIP  macOS voice input (Windows is covered by e2e-jarvis-voice.cjs)')
    return
  }
  const t = makeChecker()
  const helper = path.join(ROOT, 'build', 'mac-voice', 'sd-listen')
  t.check('the speech helper is built', fs.existsSync(helper), helper)
  if (!fs.existsSync(helper)) return process.exit(t.summary() === 0 ? 0 : 1)

  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-macvoice-')))
  const userData = path.join(root, 'userdata')
  fs.mkdirSync(userData)
  const spoken = path.join(root, 'spoken.wav')
  const silent = path.join(root, 'silent.wav')
  execFileSync('say', ['-o', spoken, '--data-format=LEI16@16000', SENTENCE])
  execFileSync('say', ['-o', silent, '--data-format=LEI16@16000', '[[slnc 1500]]'])
  // The app asks for the WAV at each listen, so the test switches files through this pointer.
  const pointer = path.join(root, 'current.wav')
  const use = (file) => { fs.rmSync(pointer, { force: true }); if (file) fs.copyFileSync(file, pointer) }
  process.env.SESSIONDECK_VOICE_WAV = pointer

  let app
  try {
    app = await launchApp({ port: 9481, userData })
    await sleep(1200)
    const ev = (expression) => app.evaluate(expression)
    const notice = () => ev(`document.querySelector('[data-jarvis-notice]')?.innerText ?? ''`)
    const clickMic = async () => {
      const point = await waitFor(() => ev(`(() => { const n = document.querySelector('[data-jarvis-mic]'); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`), 8000, 200)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await app.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
      }
    }
    const waitNotice = (test) => waitFor(async () => { const text = await notice(); return test(text) ? text : null }, 90000, 300)

    await ev(`window.api.updateSettings({ jarvis: { agent: 'claude' } })`)
    await ev('document.activeElement && document.activeElement.blur(); true')
    await app.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'J', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: APP_MOD | SHIFT })
    await app.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'J', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: APP_MOD | SHIFT })
    const jarvis = await waitFor(async () => (await ev('window.api.getStore()')).data.sessions.find((s) => s.role === 'jarvis') ?? null, 15000, 300)
    t.check('the panel opens Jarvis', !!jarvis)
    t.check('the mic button is there on macOS', (await ev(`!!document.querySelector('[data-jarvis-mic]')`)) === true)
    await waitFor(async () => (strip((await ev(`window.api.ptyReplay(${JSON.stringify(jarvis.id)})`)).data).length > 200 ? true : null), 60000, 1000)
    await sleep(4000)

    // Silence first (nothing is sent to Jarvis), then a missing file, then the real sentence.
    use(silent)
    await clickMic()
    const nothing = await waitNotice((text) => text === 'Nothing was understood.' || text.startsWith('Heard') || /fail|not/i.test(text) && !text.startsWith('Listening'))
    t.check('a silent recording gives "Nothing was understood."', nothing === 'Nothing was understood.', String(nothing))

    use(null)
    await clickMic()
    const missing = await waitNotice((text) => !text.startsWith('Listening') && text !== 'Nothing was understood.')
    t.check('a missing recording gives a readable error', typeof missing === 'string' && missing.startsWith('Speech recognition failed'), String(missing))

    use(spoken)
    await clickMic()
    const heard = await waitNotice((text) => text.startsWith('Heard'))
    t.check(`the mic button recognizes "${SENTENCE}"`, !!heard && /what time is it/i.test(heard), String(heard))
    const typed = await waitFor(async () => (/what time is it/i.test(strip((await ev(`window.api.ptyReplay(${JSON.stringify(jarvis.id)})`)).data)) ? true : null), 20000, 500)
    t.check('...and sends it to Jarvis', typed === true)
    const log = fs.readFileSync(path.join(app.userData, 'jarvis', 'actions.log'), 'utf8')
    t.check('...and logs it as a voice command', /"tool":"voice"/.test(log) && /what time is it/i.test(log))
  } catch (error) {
    t.check('no unexpected error', false, String(error && error.stack ? error.stack.split('\n')[0] : error))
  } finally {
    if (app) app.kill()
  }
  process.exitCode = t.summary() === 0 ? 0 : 1
}

main()
