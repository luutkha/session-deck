// Cursor workspace trust marker (overnight item 3). `cursor-agent --trust` only skips the trust question in headless
// mode; the interactive CLI looks for <configDir>/projects/<slug>/.workspace-trusted (the way Orca pre-trusts a folder).
// Writing it up front keeps the trust menu from swallowing the first prompt Jarvis types.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cursorConfigDir } from './hooksFile'

/** Folder slug Cursor uses: the absolute path with every run of non-alphanumerics turned into one `-`, no edge dashes. */
export function cursorWorkspaceSlug(cwd: string): string {
  return resolve(cwd).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

export function cursorTrustMarkerPath(configDir: string, cwd: string): string {
  return join(configDir, 'projects', cursorWorkspaceSlug(cwd), '.workspace-trusted')
}

/** Best effort: a failure (read-only home, odd path) only means Cursor asks once itself. Never throws. */
export function ensureCursorWorkspaceTrusted(cwd: string, configDir: string = cursorConfigDir()): void {
  try {
    const marker = cursorTrustMarkerPath(configDir, cwd)
    mkdirSync(join(marker, '..'), { recursive: true })
    writeFileSync(marker, JSON.stringify({ trustedAt: new Date().toISOString(), workspacePath: resolve(cwd) }), { flag: 'w' })
  } catch {
    /* Cursor will ask itself */
  }
}
