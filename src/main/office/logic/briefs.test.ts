import { describe, expect, it } from 'vitest'
import { briefNeedsFile, briefPointerText } from './briefs'

describe('D119 long briefs', () => {
  it('writes a brief to a file only when it is over the cap', () => {
    expect(briefNeedsFile('a'.repeat(3500))).toBe(false)
    expect(briefNeedsFile('a'.repeat(3501))).toBe(true)
  })

  it('points the session at the file and repeats the first line', () => {
    const text = '\n[Office] Task t-1: do it\nmore details'
    expect(briefPointerText('C:\\data\\office\\briefs\\t-1-1.md', text)).toBe(
      '[Office] Your full brief is in this file; read it completely before you act: C:\\data\\office\\briefs\\t-1-1.md\n[Office] Task t-1: do it'
    )
  })
})
