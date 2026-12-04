import { describe, expect, it } from 'vitest'
import { scopesOverlap, validateScope } from './officeScope'

describe('validateScope', () => {
  it('trims items and unifies Windows separators', () => {
    expect(validateScope(['  src/a.ts  ', 'src\\b\\c.ts'])).toEqual(['src/a.ts', 'src/b/c.ts'])
    expect(validateScope(['./src/a.ts'])).toEqual(['src/a.ts'])
  })

  it('rejects a value that is not a non-empty list within the cap', () => {
    expect(() => validateScope('src/a.ts')).toThrow('A scope must be a list of file paths or globs.')
    expect(() => validateScope(undefined)).toThrow('A scope must be a list of file paths or globs.')
    expect(() => validateScope([])).toThrow('A scope needs 1 to 20 file paths or globs.')
    expect(() => validateScope(Array.from({ length: 21 }, (_, index) => `src/${index}.ts`))).toThrow(
      'A scope needs 1 to 20 file paths or globs.'
    )
  })

  it('rejects a non-text, empty or too-long item by its number', () => {
    expect(() => validateScope(['src/a.ts', 3])).toThrow('Scope item 2 must be text.')
    expect(() => validateScope(['src/a.ts', '   '])).toThrow('Scope item 2 is empty.')
    expect(() => validateScope(['src/a.ts', 'x'.repeat(201)])).toThrow(
      'Scope item 2 is longer than 200 characters.'
    )
  })

  it('refuses absolute paths, drive letters and ".."', () => {
    expect(() => validateScope(['C:/repo/a.ts'])).toThrow('Scope item 1 must be relative to the repo, with no drive letter.')
    expect(() => validateScope(['c:\\repo\\a.ts'])).toThrow('Scope item 1 must be relative to the repo, with no drive letter.')
    expect(() => validateScope(['/etc/passwd'])).toThrow('Scope item 1 must be relative to the repo, with no leading slash.')
    expect(() => validateScope(['\\\\server\\share\\a.ts'])).toThrow(
      'Scope item 1 must be relative to the repo, with no leading slash.'
    )
    expect(() => validateScope(['src/../secrets.txt'])).toThrow('Scope item 1 must not go up with "..".')
    expect(() => validateScope(['src/a.ts', '../a.ts'])).toThrow('Scope item 2 must not go up with "..".')
  })

  it('allows dots inside a name and globs', () => {
    expect(validateScope(['src/a..b.ts', 'src/**/*.ts'])).toEqual(['src/a..b.ts', 'src/**/*.ts'])
  })
})

describe('scopesOverlap', () => {
  it('treats an empty or absent scope as unknown, overlapping everything', () => {
    expect(scopesOverlap(undefined, ['src/a.ts'])).toBe(true)
    expect(scopesOverlap(['src/a.ts'], undefined)).toBe(true)
    expect(scopesOverlap([], ['src/a.ts'])).toBe(true)
    expect(scopesOverlap(['src/a.ts'], [])).toBe(true)
    expect(scopesOverlap(['.'], ['src/a.ts'])).toBe(true)
  })

  it('overlaps the same path, whatever the case or separators', () => {
    expect(scopesOverlap(['src/a.ts'], ['src/a.ts'])).toBe(true)
    expect(scopesOverlap(['SRC\\A.ts'], ['src/a.ts'])).toBe(true)
  })

  it('overlaps a folder and a path inside it, in both directions', () => {
    expect(scopesOverlap(['src/a'], ['src/a/b.ts'])).toBe(true)
    expect(scopesOverlap(['src/a/b.ts'], ['src/a'])).toBe(true)
    expect(scopesOverlap(['src/a/'], ['src/a/b.ts'])).toBe(true)
    expect(scopesOverlap(['src/a'], ['src/ab.ts'])).toBe(false)
    expect(scopesOverlap(['src/a.ts'], ['src/a/b.ts'])).toBe(false)
  })

  it('lets a glob collide with a literal path it matches', () => {
    expect(scopesOverlap(['src/**/*.ts'], ['src/a/b.ts'])).toBe(true)
    expect(scopesOverlap(['**/*.sql'], ['db/001.sql'])).toBe(true)
    expect(scopesOverlap(['src/*.ts'], ['src/a.ts'])).toBe(true)
    expect(scopesOverlap(['lib/*.ts'], ['src/a/b.ts'])).toBe(false)
  })

  it('waits when a literal path sits under the glob’s folder, even if the glob may not name it exactly', () => {
    // The scope cannot say whether "src/a/b.ts" is a file; overlapping is the safe answer.
    expect(scopesOverlap(['src/*.ts'], ['src/a/b.ts'])).toBe(true)
  })

  it('treats a literal folder the glob reaches into as an overlap', () => {
    expect(scopesOverlap(['src/a/**/*.ts'], ['src/a'])).toBe(true)
    expect(scopesOverlap(['src/**'], ['src/a'])).toBe(true)
    expect(scopesOverlap(['lib/**'], ['src/a'])).toBe(false)
  })

  it('compares two globs by their static prefixes', () => {
    expect(scopesOverlap(['src/a/**'], ['src/b/**'])).toBe(false)
    expect(scopesOverlap(['src/**'], ['src/b/**'])).toBe(true)
    expect(scopesOverlap(['src/a/**'], ['src/a/b/**'])).toBe(true)
    expect(scopesOverlap(['**/*.ts'], ['src/a.ts'])).toBe(true)
    expect(scopesOverlap(['**/*.ts'], ['**/*.sql'])).toBe(true)
  })

  it('checks every item pair and is true when any pair overlaps', () => {
    expect(scopesOverlap(['docs/a.md', 'src/a.ts'], ['docs/b.md', 'src'])).toBe(true)
    expect(scopesOverlap(['docs/a.md', 'tests/a.ts'], ['docs/b.md', 'src'])).toBe(false)
  })
})
