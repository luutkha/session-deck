// Builds the Windows installer with a date-stamped file name (D146):
// release/SessionDeckVer_<DDMMYYYY>.exe, e.g. SessionDeckVer_19122026.exe.
// electron-builder fills ${env.BUILD_DATE} in electron-builder.yml; the date is
// computed here so every `npm run dist` names the installer by its build day.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** Local build date as DDMMYYYY, zero-padded (19 Dec 2026 -> 19122026). */
export function buildDateStamp(date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0')
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  return `${dd}${mm}${date.getFullYear()}`
}

function runElectronBuilder() {
  const require = createRequire(import.meta.url)
  const cli = require.resolve('electron-builder/cli.js')
  const buildDate = buildDateStamp()
  console.log(`Building Windows installer: SessionDeckVer_${buildDate}.exe`)
  // Spawn Node with the CLI script directly: a bare `electron-builder` is a .cmd
  // shim on Windows and is not found without a shell.
  const child = spawn(process.execPath, [cli, '--win'], {
    stdio: 'inherit',
    env: { ...process.env, BUILD_DATE: buildDate }
  })
  child.on('error', (err) => {
    console.error(err)
    process.exitCode = 1
  })
  child.on('exit', (code, signal) => {
    if (signal) {
      console.error(`electron-builder stopped by ${signal}`)
      process.exitCode = 1
    } else {
      process.exitCode = code ?? 1
    }
  })
}

const isEntry = process.argv[1] != null && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isEntry) runElectronBuilder()
