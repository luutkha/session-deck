import { describe, expect, it } from 'vitest'
import { createVoiceListener, listenCommand, listenErrorMessage, listenScript, macListenErrorMessage, parseListenOutput, voiceInputSupported } from './voice'

describe('voice input', () => {
  it('builds a dictation script for the microphone or a WAV file (quotes escaped)', () => {
    expect(listenScript(null)).toContain('$r.SetInputToDefaultAudioDevice()')
    expect(listenScript("C:\\it's\\a.wav")).toContain("$r.SetInputToWaveFile('C:\\it''s\\a.wav')")
    expect(listenScript(null)).toContain('DictationGrammar')
  })

  it('reads the words, or null when nothing was understood', () => {
    expect(parseListenOutput('"List my sessions please"')).toBe('List my sessions please')
    expect(parseListenOutput('null')).toBeNull()
    expect(parseListenOutput('""')).toBeNull()
    expect(parseListenOutput('')).toBeNull()
    expect(() => parseListenOutput('{"a":1}')).toThrow()
  })

  it('explains the usual failures in plain words', () => {
    expect(listenErrorMessage('No recognizer is installed.')).toContain('no speech recognizer')
    expect(listenErrorMessage('Cannot find the requested audio device')).toContain('microphone')
    expect(listenErrorMessage('\nSomething else broke\nat line 1')).toBe('Speech recognition failed: Something else broke')
  })

  it('refuses on Linux', async () => {
    await expect(createVoiceListener({ wavFile: () => null, platform: 'linux' }).listen()).rejects.toThrow('Windows and macOS only')
  })
})

describe('listenCommand (D123)', () => {
  it('runs PowerShell with the System.Speech script on Windows', () => {
    const cmd = listenCommand({ wavFile: () => null, platform: 'win32' })
    expect(cmd.file).toBe('powershell.exe')
    expect(cmd.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command'])
    expect(cmd.args[3]).toContain('System.Speech')
  })

  it('runs the bundled helper on macOS with the same silences, and --wav for the test seam', () => {
    const live = listenCommand({ wavFile: () => null, platform: 'darwin', macHelper: () => '/app/build/mac-voice/sd-listen' })
    expect(live.file).toBe('/app/build/mac-voice/sd-listen')
    expect(live.args).toEqual(['--initial-silence', '8', '--max', '30'])
    const wav = listenCommand({ wavFile: () => '/tmp/a b.wav', platform: 'darwin', macHelper: () => '/h' })
    expect(wav.args).toEqual(['--initial-silence', '8', '--max', '30', '--wav', '/tmp/a b.wav'])
  })
})

describe('macListenErrorMessage', () => {
  it('turns each helper code into advice', () => {
    expect(macListenErrorMessage('not-authorized: x')).toContain('Privacy & Security > Speech Recognition')
    expect(macListenErrorMessage('no-microphone: x')).toContain('Privacy & Security > Microphone')
    expect(macListenErrorMessage('dictation-off: x')).toContain('Keyboard > Dictation')
    expect(macListenErrorMessage('no-recognizer: no on-device speech model for vi_VN')).toContain('vi_VN')
    expect(macListenErrorMessage('failed: the audio file could not be read')).toBe('Speech recognition failed: the audio file could not be read')
    expect(macListenErrorMessage('')).toBe('Speech recognition failed: unknown error')
  })
})

describe('voiceInputSupported', () => {
  it('is Windows always, macOS with the helper, never Linux', () => {
    expect(voiceInputSupported('win32', null)).toBe(true)
    expect(voiceInputSupported('darwin', '/h')).toBe(true)
    expect(voiceInputSupported('darwin', null)).toBe(false)
    expect(voiceInputSupported('linux', '/h')).toBe(false)
  })
})
