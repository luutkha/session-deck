// The `opencode` CLI runner (D79): the read-only session list and the fork's export/import. On Windows the command
// line is built from shell-safe tokens, so a temp path with a space survives.

import { execFile } from 'node:child_process'

/**
 * D79: the `opencode` runner serves the read-only session list and the fork's export/import. A hung CLI must never
 * hold a launch hostage (the list runs in the background), but a long conversation's export/import needs more than
 * the list does, so the limit is generous and only these rare calls ever wait for it.
 */
const OPENCODE_RUN_TIMEOUT_MS = 30_000
const OPENCODE_RUN_MAX_BUFFER = 20 * 1024 * 1024

/** A shell-safe token: ids, flags and model ids need no quotes; anything else is quoted defensively. */
function shellToken(token: string): string {
  return /^[A-Za-z0-9_./:=@\\-]+$/.test(token) ? token : `"${token.replace(/"/g, '""')}"`
}

/**
 * Runs `opencode <args>` (read-only session list, and the fork's export/import, D79). Resolved like capabilities.ts:
 * `opencode.cmd` on Windows needs the shell, and the arguments are always an internal array (never user text). On
 * Windows the command line is built here from those tokens, each quoted, so a temp path with a space survives.
 * `cwd` matters: `opencode session list` lists the project of the folder it runs in.
 */
export function defaultOpencodeRun(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject): void => {
    try {
      const shell = process.platform === 'win32'
      const file = shell ? ['opencode', ...args.map(shellToken)].join(' ') : 'opencode'
      execFile(
        file,
        shell ? [] : args,
        {
          ...(cwd !== undefined ? { cwd } : {}),
          shell,
          timeout: OPENCODE_RUN_TIMEOUT_MS,
          windowsHide: true,
          encoding: 'utf8',
          maxBuffer: OPENCODE_RUN_MAX_BUFFER
        },
        (error, stdout): void => {
          if (error !== null) {
            reject(error)
            return
          }
          resolve(typeof stdout === 'string' ? stdout : '')
        }
      )
    } catch (error) {
      reject(error)
    }
  })
}