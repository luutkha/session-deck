// Jarvis voice input (D54): one spoken sentence -> text, offline, no cloud service, no key.
// - Windows: the built-in recognizer (System.Speech, through PowerShell).
// - macOS (D123): the bundled helper `sd-listen` (native/mac-voice), Apple's on-device SpeechAnalyzer on macOS 26+.
// - Linux: not available (the mic button is hidden there).
// Both print a JSON string (the words) or null. Test seam: SESSIONDECK_VOICE_WAV makes them read a WAV file instead of
// the microphone (the e2e creates one with the system's own text-to-speech).
import { spawn, type ChildProcess } from 'node:child_process'

/** Seconds of silence before giving up when nothing is said, and the longest sentence. */
export const LISTEN_INITIAL_SILENCE_S = 8
export const LISTEN_MAX_S = 30

/** The PowerShell script: prints a JSON string (the words), or null when nothing was understood. */
export function listenScript(wavFile: string | null): string {
  const input = wavFile === null
    ? '$r.SetInputToDefaultAudioDevice()'
    : `$r.SetInputToWaveFile('${wavFile.replace(/'/g, "''")}')`
  return [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Speech',
    '$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine',
    '$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))',
    input,
    `$r.InitialSilenceTimeout = [TimeSpan]::FromSeconds(${LISTEN_INITIAL_SILENCE_S})`,
    '$r.EndSilenceTimeout = [TimeSpan]::FromSeconds(1.2)',
    `$res = $r.Recognize([TimeSpan]::FromSeconds(${LISTEN_MAX_S}))`,
    '$r.Dispose()',
    'if ($res -ne $null) { [Console]::Out.Write((ConvertTo-Json $res.Text -Compress)) } else { [Console]::Out.Write("null") }'
  ].join('; ')
}

/** The words from the script's output; null when nothing was understood. Throws for output that is not ours. */
export function parseListenOutput(stdout: string): string | null {
  const value: unknown = JSON.parse(stdout.trim() || 'null')
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('Unexpected speech output')
  const text = value.trim()
  return text.length === 0 ? null : text
}

/** A user-readable reason for a failed macOS helper run (its stderr starts with a code, see sd-listen.swift). */
export function macListenErrorMessage(stderr: string): string {
  if (/^not-authorized:/m.test(stderr)) return 'Speech recognition is not allowed. Allow "SessionDeck Voice" in System Settings > Privacy & Security > Speech Recognition.'
  if (/^no-microphone:/m.test(stderr)) return 'No microphone could be used. Allow "SessionDeck Voice" in System Settings > Privacy & Security > Microphone.'
  if (/^dictation-off:/m.test(stderr)) return 'Turn on Dictation in System Settings > Keyboard > Dictation (needed before macOS 26).'
  if (/^no-recognizer:/m.test(stderr)) return `No speech model for your language: ${(/^no-recognizer:\s*(.*)$/m.exec(stderr)?.[1] ?? '').trim()}`
  const line = stderr.split(/\r?\n/).find((l) => l.trim().length > 0) ?? 'unknown error'
  return `Speech recognition failed: ${line.replace(/^failed:\s*/, '').trim().slice(0, 200)}`
}

/** Whether voice input exists on this system: Windows, and macOS when the helper is there. */
export function voiceInputSupported(platform: NodeJS.Platform, macHelper: string | null): boolean {
  return platform === 'win32' || (platform === 'darwin' && macHelper !== null)
}

/** A user-readable reason for a failed recognition (PowerShell's error text). */
export function listenErrorMessage(stderr: string): string {
  if (/no recognizer/i.test(stderr)) return 'Windows has no speech recognizer for your language. Add one in Settings > Time & language > Speech.'
  if (/audio|device|microphone/i.test(stderr)) return 'No microphone could be used. Check Settings > Privacy & security > Microphone (allow desktop apps).'
  const line = stderr.split(/\r?\n/).find((l) => l.trim().length > 0) ?? 'unknown error'
  return `Speech recognition failed: ${line.trim().slice(0, 200)}`
}

export interface VoiceListener {
  /** Listens for one sentence. Resolves with the words, or null when nothing was said or it was cancelled. */
  listen(): Promise<string | null>
  cancel(): void
}

export interface VoiceListenerOptions {
  readonly wavFile: () => string | null
  readonly platform: NodeJS.Platform
  /** D123: absolute path of the macOS helper (sd-listen), null when it was not built/bundled. Asked at each listen. */
  readonly macHelper?: () => string | null
}

/** The program, arguments and error mapper for one listen on this system; throws when there is none. */
export function listenCommand(options: VoiceListenerOptions): { file: string; args: string[]; errorMessage: (stderr: string) => string } {
  const wav = options.wavFile()
  if (options.platform === 'win32') {
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', listenScript(wav)], errorMessage: listenErrorMessage }
  }
  if (options.platform === 'darwin') {
    const helper = options.macHelper?.() ?? null
    if (helper === null) {
      throw new Error('Voice input needs the macOS speech helper, which is missing from this build (npm run build:mac-voice).')
    }
    const args = ['--initial-silence', String(LISTEN_INITIAL_SILENCE_S), '--max', String(LISTEN_MAX_S), ...(wav !== null ? ['--wav', wav] : [])]
    return { file: helper, args, errorMessage: macListenErrorMessage }
  }
  throw new Error('Voice input works on Windows and macOS only.')
}

export function createVoiceListener(options: VoiceListenerOptions): VoiceListener {
  let current: ChildProcess | null = null
  let cancelled = false

  return {
    listen(): Promise<string | null> {
      let command: ReturnType<typeof listenCommand>
      try {
        command = listenCommand(options)
      } catch (error) {
        return Promise.reject(error)
      }
      if (current !== null) return Promise.reject(new Error('Already listening.'))
      cancelled = false
      return new Promise((resolve, reject) => {
        const child = spawn(command.file, command.args, { windowsHide: true })
        current = child
        let out = ''
        let err = ''
        child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
        child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
        child.on('error', (error) => {
          current = null
          reject(error)
        })
        child.on('close', (code) => {
          current = null
          if (cancelled) return resolve(null)
          if (code !== 0) return reject(new Error(command.errorMessage(err)))
          try {
            resolve(parseListenOutput(out))
          } catch {
            reject(new Error(command.errorMessage(err || out)))
          }
        })
      })
    },

    cancel(): void {
      if (current === null) return
      cancelled = true
      current.kill()
    }
  }
}
