// D123: reads one generic password from the macOS login Keychain with Apple's own `security` tool. Used only for
// Claude Code's login on macOS (the quota bars, on a manual refresh). The secret is returned to the caller and never
// logged; a failure says nothing about the item (no stderr is kept). macOS may ask once to allow access.
import { execFile } from 'node:child_process'

/** Long enough for the user to answer macOS's "allow access" prompt the first time (the read only runs on a manual refresh). */
export const KEYCHAIN_TIMEOUT_MS = 60_000

export type KeychainRunner = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>

const realRunner: KeychainRunner = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error !== null) {
        reject(new Error('keychain read failed'))
        return
      }
      resolve(stdout)
    })
  })

/** The password of the item with this service name (`security find-generic-password -s <service> -w`). */
export async function readKeychainPassword(service: string, run: KeychainRunner = realRunner): Promise<string> {
  const out = await run('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], KEYCHAIN_TIMEOUT_MS)
  const value = out.replace(/\r?\n$/, '')
  if (value.length === 0) throw new Error('keychain item is empty')
  return value
}
