// Office mode (D102): the Office settings store and the resolved hub paths.

import type { OfficeSettingsFile } from '../../../shared/officeTypes'
import { defaultOfficeSettings, parseOfficeSettings, serializeOfficeSettings } from '../officeConfigFile'

export interface OfficeSettingsStoreDeps {
  readonly officeDir: string
  readonly configPath: string
  readonly readFileSync: (path: string) => string | null
  readonly writeFile: (path: string, text: string) => Promise<void>
  readonly mkdir: (path: string) => Promise<void>
  readonly onError: (error: unknown) => void
}

export interface OfficeSettingsStore {
  /** Parsed on EVERY call: a Settings save applies to the next getter, not to the next app start. */
  read(): OfficeSettingsFile
  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  write(settings: OfficeSettingsFile): Promise<void>
}

export function createOfficeSettingsStore(deps: OfficeSettingsStoreDeps): OfficeSettingsStore {
  let writes: Promise<void> = Promise.resolve()
  return {
    read(): OfficeSettingsFile {
      try {
        const text = deps.readFileSync(deps.configPath)
        return text === null ? defaultOfficeSettings() : parseOfficeSettings(JSON.parse(text))
      } catch (error) {
        deps.onError(error)
        return defaultOfficeSettings()
      }
    },
    write(settings: OfficeSettingsFile): Promise<void> {
      const text = serializeOfficeSettings(settings)
      const run = writes.then(async () => {
        await deps.mkdir(deps.officeDir)
        await deps.writeFile(deps.configPath, text)
      })
      writes = run.catch(() => undefined)
      return run
    }
  }
}

/** Settings.hubRoot wins; empty means the default folder under <userData>/office. */
export function resolvedHubRoot(settings: OfficeSettingsFile, defaultHubRoot: string): string {
  return settings.hubRoot !== '' ? settings.hubRoot : defaultHubRoot
}

/** Settings.questionHubPath wins; empty means the default file under <userData>/office. */
export function resolvedQuestionPath(settings: OfficeSettingsFile, defaultQuestionPath: string): string {
  return settings.questionHubPath !== '' ? settings.questionHubPath : defaultQuestionPath
}
