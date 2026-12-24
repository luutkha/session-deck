// D123: builds the macOS speech helper (native/mac-voice/sd-listen.swift) into build/mac-voice/sd-listen, with its
// Info.plist embedded (usage strings for the microphone and speech permission). Does nothing on Windows/Linux, and
// only warns when swiftc is missing (voice input then says how to get it). Run: npm run build:mac-voice
// `--soft` (used by postinstall): a failed compile only warns, so `npm install` never fails because of voice input.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'native', 'mac-voice')
const OUT_DIR = path.join(ROOT, 'build', 'mac-voice')
const OUT = path.join(OUT_DIR, 'sd-listen')

function main() {
  if (process.platform !== 'darwin') {
    console.log('build-mac-voice: not macOS, nothing to build')
    return
  }
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' })
  } catch {
    console.warn('build-mac-voice: swiftc not found (install the Xcode command line tools: xcode-select --install); voice input stays off')
    return
  }
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const plist = path.join(SRC, 'Info.plist')
  execFileSync('xcrun', [
    'swiftc', '-O', '-swift-version', '5', path.join(SRC, 'sd-listen.swift'), '-o', OUT,
    '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos11`,
    '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist
  ], { stdio: 'inherit' })
  // Ad-hoc sign with the embedded Info.plist bound in, so macOS can tie the permission to this binary.
  execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'dev.sessiondeck.listen', OUT], { stdio: 'inherit' })
  console.log(`build-mac-voice: built ${path.relative(ROOT, OUT)}`)
}

try {
  main()
} catch (error) {
  if (!process.argv.includes('--soft')) throw error
  console.warn(`build-mac-voice: the speech helper did not build (${error && error.message ? error.message.split('\n')[0] : error}); voice input stays off`)
}
