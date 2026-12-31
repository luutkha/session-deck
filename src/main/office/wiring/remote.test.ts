// Office mode (D104): the phone answers page — it follows the settings and restarts on a new port.

import { describe, expect, it } from 'vitest'

import {
  CONFIG_PATH,
  IPC,
  USER_DATA,
  invoke,
  join,
  settingsText,
  setup
} from './testHelpers'
import type {
  OfficeSnapshot
} from './testHelpers'

describe('createOfficeWiring phone answers', () => {
  const REMOTE_PATH = join(USER_DATA, 'office', 'remote.json')

  function remoteSettings(enabled: boolean, port = 47821): Record<string, unknown> {
    const parsed = JSON.parse(settingsText({ remoteAnswers: { enabled, port } })) as Record<string, unknown>
    // The file carries a version; the settings IPC payload is only the settings themselves.
    delete parsed.version
    return parsed
  }

  function savedToken(files: ReadonlyMap<string, string>): string {
    return (JSON.parse(files.get(REMOTE_PATH) ?? '{}') as { token?: string }).token ?? ''
  }

  it('starts the page on its port when enabled and shows one link per LAN address', async () => {
    const { wiring, files, remoteListens, remoteStops } = setup()
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    await wiring.start()

    expect(remoteListens).toEqual([{ port: 47821, host: '0.0.0.0' }])
    const token = savedToken(files)
    expect(token.length).toBeGreaterThanOrEqual(32)
    const snapshot = await wiring.snapshot()
    expect(snapshot.remote).toEqual({ enabled: true, urls: [`http://192.168.1.5:47821/?t=${token}`] })

    await wiring.stop()
    expect(remoteStops()).toBe(1)
  })

  it('keeps the page off and writes no token while the setting is off', async () => {
    const { wiring, files, remoteListens } = setup()
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.remote).toEqual({ enabled: false, urls: [] })
    expect(remoteListens).toEqual([])
    expect(files.has(REMOTE_PATH)).toBe(false)
  })

  it('keeps a valid token from remote.json and replaces a broken one', async () => {
    const { wiring, files } = setup()
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    files.set(REMOTE_PATH, JSON.stringify({ token: 'a'.repeat(40) }))
    await wiring.start()
    expect(savedToken(files)).toBe('a'.repeat(40))

    const second = setup()
    second.files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    second.files.set(REMOTE_PATH, '{ not json')
    await second.wiring.start()
    expect(savedToken(second.files)).not.toBe('{ not json')
    expect(savedToken(second.files).length).toBeGreaterThanOrEqual(32)
  })

  it('restarts the page on a new port and stops it when switched off', async () => {
    const { wiring, files, remoteListens, remoteStops } = setup()
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    await wiring.start()
    expect(remoteListens.map((listen) => listen.port)).toEqual([47821])

    await invoke(IPC.officeSetSettings, remoteSettings(true, 47822))
    expect(remoteListens.map((listen) => listen.port)).toEqual([47821, 47822])
    expect(remoteStops()).toBe(1)

    const snapshot = (await invoke(IPC.officeSetSettings, remoteSettings(false))) as OfficeSnapshot
    expect(snapshot.remote).toEqual({ enabled: false, urls: [] })
    expect(remoteStops()).toBe(2)
  })

  it('puts a page that cannot start in the error banner', async () => {
    const { wiring, files } = setup({ failRemote: true })
    files.set(CONFIG_PATH, settingsText({ remoteAnswers: { enabled: true, port: 47821 } }))
    await wiring.start()

    const snapshot = await wiring.snapshot()
    expect(snapshot.remote.enabled).toBe(false)
    expect(snapshot.remote.urls).toEqual([])
    expect(snapshot.remote.error).toContain('47821')
    expect(snapshot.errors[0]).toMatchObject({ where: 'Phone answers' })
    expect(snapshot.errors[0]?.message).toContain('EADDRINUSE')
  })
})
