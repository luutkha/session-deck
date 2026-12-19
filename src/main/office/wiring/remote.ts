// Office mode (D104): the phone answers page — its token, its server and the one settings path that saves
// the file and keeps the page in step with it (D109).

import type { OfficeWiringContext } from './context'
import type { OfficeRemoteView, OfficeSettingsFile } from '../../../shared/officeTypes'
import { isRecord } from '../../../shared/guards'
import { validateOfficeSettings } from '../officeConfigFile'
import { createOfficeRemote, newRemoteToken } from '../officeRemote'
import type { OfficeRemote } from '../officeRemote'
import { REMOTE_TOKEN_MIN } from './rules'

export interface CreateRemoteDeps extends Pick<OfficeWiringContext, 'applyAnswers' | 'deps' | 'getKnownTasks' | 'io' | 'officeDir' | 'pushNow' | 'questionHub' | 'readSettings' | 'remotePath' | 'reportError' | 'settingsStore'> {}

export interface CreateRemoteCapability extends Pick<OfficeWiringContext, 'officeRemote' | 'remoteView' | 'reconcileRemote' | 'stopRemote' | 'saveSettings'> {}

export function createRemote(ctx: CreateRemoteDeps): CreateRemoteCapability {

  const {
    applyAnswers,
    deps,
    getKnownTasks,
    io,
    officeDir,
    pushNow,
    questionHub,
    readSettings,
    remotePath,
    reportError,
    settingsStore
  } = ctx

  // ---- D104: the phone answers page --------------------------------------------------------------------------------
  let remote: OfficeRemote | null = null
  /** The port the page listens on; 0 = not running (view().enabled stays the truth after a failed start). */
  let remotePort = 0

  /** The link's token: read from office/remote.json, made and kept there when it is missing or broken. */
  const readRemoteToken = (): string => {
    let text: string | null = null
    try {
      text = io.readFileSync(remotePath)
    } catch (error) {
      deps.onError('office phone token', error)
    }
    if (text !== null) {
      try {
        const parsed: unknown = JSON.parse(text)
        if (isRecord(parsed) && typeof parsed.token === 'string' && parsed.token.trim().length >= REMOTE_TOKEN_MIN) {
          return parsed.token.trim()
        }
      } catch {
        // Broken JSON is treated like a missing token: the new one below keeps the page working.
      }
    }
    const token = newRemoteToken(io.randomBytes)
    try {
      io.mkdirSync(officeDir)
      io.writeFileSync(remotePath, `${JSON.stringify({ token }, null, 2)}\n`)
    } catch (error) {
      // The page still works for this run; the next start makes a token again.
      deps.onError('office phone token', error)
    }
    return token
  }

  const officeRemote = (): OfficeRemote => {
    if (remote === null) {
      remote = createOfficeRemote({
        listOpen: async () => (await questionHub.list()).filter((question) => question.status === 'open'),
        answer: applyAnswers,
        taskTitle: (taskId) => getKnownTasks().find((task) => task.id === taskId)?.title,
        token: readRemoteToken(),
        addresses: io.lanAddresses,
        createServer: io.createRemoteServer,
        onError: (message) => reportError('Phone answers', message)
      })
    }
    return remote
  }

  const remoteView = (): OfficeRemoteView => (remote === null ? { enabled: false, urls: [] } : remote.view())

  /** The page follows the settings: start on its port, restart for a new port, stop when it is switched off. */
  const reconcileRemote = async (): Promise<void> => {
    const wanted = readSettings().remoteAnswers
    if (!wanted.enabled) {
      remotePort = 0
      if (remote !== null) await remote.stop()
      return
    }
    const current = officeRemote()
    if (remotePort === wanted.port && current.view().enabled) return
    await current.stop()
    try {
      await current.start(wanted.port)
      remotePort = wanted.port
    } catch {
      // officeRemote already reported it through its onError (one banner line, not two).
      remotePort = 0
    }
  }

  /**
   * D109: the one save path for settings. The Setup screen and Jarvis both write through here, so the validation, the
   * phone page and the window's refresh can never drift apart.
   */
  const saveSettings = async (next: unknown): Promise<OfficeSettingsFile> => {
    const settings = validateOfficeSettings(next)
    await settingsStore.write(settings)
    // D104: the phone page follows its own switch, so a save applies without an app restart.
    await reconcileRemote()
    // D106: every other window and listener hears about a settings save too (Import applies through here).
    pushNow()
    return settings
  }

  /** D120: the page follows the settings, so the wiring stops it with the same path it starts it. */
  const stopRemote = async (): Promise<void> => {
    if (remote !== null) {
      await remote.stop()
      remotePort = 0
    }
  }

  return {
    officeRemote,
    remoteView,
    reconcileRemote,
    stopRemote,
    saveSettings
  }

}
