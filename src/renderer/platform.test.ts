import { describe, expect, it } from 'vitest'
import { rendererPlatform, voiceInputLabel, fileManagerName, revealLabel } from './platform'

describe('voiceInputLabel (D123)', () => {
  it('names the recognizer on Windows and macOS, and is null on Linux (no mic button)', () => {
    expect(voiceInputLabel('win32')).toContain('Windows speech recognition')
    expect(voiceInputLabel('darwin')).toContain('macOS speech recognition')
    expect(voiceInputLabel('linux')).toBeNull()
  })

  it('works with the platform read from a user agent', () => {
    expect(voiceInputLabel(rendererPlatform('Mozilla/5.0 (X11; Linux x86_64)'))).toBeNull()
  })
})

describe('revealLabel (D123)', () => {
  it('names the file manager of each system', () => {
    expect(revealLabel('win32')).toBe('Show in Explorer')
    expect(revealLabel('darwin')).toBe('Show in Finder')
    expect(revealLabel('linux')).toBe('Show in file manager')
    expect(fileManagerName('darwin')).toBe('Finder')
  })
})
