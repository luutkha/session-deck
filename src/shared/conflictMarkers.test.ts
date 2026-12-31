import { describe, expect, it } from 'vitest'
import { hasConflictMarkers, parseConflicts, resolveConflicts } from './conflictMarkers'

const TWO = ['a', '<<<<<<< HEAD', 'mine', '=======', 'theirs', '>>>>>>> other', 'b', '<<<<<<< HEAD', 'x', '||||||| base', 'o', '=======', 'y', '>>>>>>> other', 'c', ''].join('\n')

describe('conflict markers (D151 #9)', () => {
  it('parses plain text and blocks, with labels and a diff3 base', () => {
    const p = parseConflicts(TWO)
    expect(p.blocks).toHaveLength(2)
    expect(p.blocks[0]).toMatchObject({ oursLabel: 'HEAD', theirsLabel: 'other', ours: ['mine'], theirs: ['theirs'], base: null })
    expect(p.blocks[1]).toMatchObject({ ours: ['x'], base: ['o'], theirs: ['y'] })
    expect(p.segments.map((s) => s.kind)).toEqual(['text', 'conflict', 'text', 'conflict', 'text'])
    expect(p.malformed).toBe(false)
    expect(hasConflictMarkers(TWO)).toBe(true)
    expect(hasConflictMarkers('a\nb\n')).toBe(false)
  })

  it('resolves each block by its pick and keeps unpicked blocks', () => {
    expect(resolveConflicts(TWO, ['ours', 'theirs'])).toBe('a\nmine\nb\ny\nc\n')
    expect(resolveConflicts(TWO, ['both', 'base'])).toBe('a\nmine\ntheirs\nb\no\nc\n')
    const partial = resolveConflicts(TWO, ['theirs', null])
    expect(partial).toBe(['a', 'theirs', 'b', '<<<<<<< HEAD', 'x', '||||||| base', 'o', '=======', 'y', '>>>>>>> other', 'c', ''].join('\n'))
    expect(parseConflicts(partial).blocks).toHaveLength(1)
  })

  it('keeps CRLF line endings and a missing final line break', () => {
    const crlf = TWO.replace(/\n/g, '\r\n')
    expect(resolveConflicts(crlf, ['ours', 'ours'])).toBe('a\r\nmine\r\nb\r\nx\r\nc\r\n')
    expect(resolveConflicts('<<<<<<< a\n1\n=======\n2\n>>>>>>> b', ['theirs'])).toBe('2')
  })

  it('refuses stale picks, a base pick without a base, and broken markers', () => {
    expect(() => resolveConflicts(TWO, ['ours'])).toThrow('changed since it was shown')
    expect(() => resolveConflicts('<<<<<<< a\n1\n=======\n2\n>>>>>>> b\n', ['base'])).toThrow('no base version')
    const broken = 'a\n<<<<<<< HEAD\nmine\n=======\nno end\n'
    expect(parseConflicts(broken).malformed).toBe(true)
    expect(hasConflictMarkers(broken)).toBe(true)
    expect(() => resolveConflicts(broken, [])).toThrow('broken conflict markers')
  })

  it('an empty side resolves to nothing', () => {
    expect(resolveConflicts('a\n<<<<<<< HEAD\n=======\nnew\n>>>>>>> x\nb\n', ['ours'])).toBe('a\nb\n')
  })
})
