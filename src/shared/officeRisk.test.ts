import { describe, expect, it } from 'vitest'
import { assessRisk, DEFAULT_RISK_PATTERNS, matchGlob, RISK_LINES_MAX } from './officeRisk'

const NOW = 1_700_000_000_000

describe('matchGlob', () => {
  it('matches * inside one folder and ? as one character', () => {
    expect(matchGlob('src/*.ts', 'src/a.ts')).toBe(true)
    expect(matchGlob('src/*.ts', 'src/a/b.ts')).toBe(false)
    expect(matchGlob('src/?.ts', 'src/a.ts')).toBe(true)
    expect(matchGlob('src/?.ts', 'src/ab.ts')).toBe(false)
  })

  it('lets ** cross folders and also match at the repo root', () => {
    expect(matchGlob('**/*.sql', 'db/x.sql')).toBe(true)
    expect(matchGlob('**/*.sql', 'x.sql')).toBe(true)
    expect(matchGlob('**/*.sql', 'x.ts')).toBe(false)
    expect(matchGlob('**/auth/**', 'auth/login.ts')).toBe(true)
    expect(matchGlob('**/auth/**', 'src/auth/login.ts')).toBe(true)
    expect(matchGlob('**/auth/**', 'src/authz/login.ts')).toBe(false)
    expect(matchGlob('**', 'any/where.ts')).toBe(true)
  })

  it('anchors the pattern and escapes dots', () => {
    expect(matchGlob('a.ts', 'aXts')).toBe(false)
    expect(matchGlob('a.ts', 'x/a.ts')).toBe(false)
    expect(matchGlob('package.json', 'package.json')).toBe(true)
    expect(matchGlob('package.json', 'sub/package.json')).toBe(false)
    expect(matchGlob('.github/workflows/**', '.github/workflows/ci.yml')).toBe(true)
    expect(matchGlob('.github/workflows/**', 'foo/.github/workflows/ci.yml')).toBe(false)
  })

  it('is case-insensitive and takes Windows backslashes', () => {
    expect(matchGlob('**/*.SQL', 'db/X.sql')).toBe(true)
    expect(matchGlob('**/auth/**', 'src\\Auth\\Login.ts')).toBe(true)
    expect(matchGlob('**/*.sql', './db/x.sql')).toBe(true)
  })

  it('has no empty-pattern shortcut', () => {
    expect(matchGlob('', 'src/a.ts')).toBe(false)
  })
})

describe('DEFAULT_RISK_PATTERNS', () => {
  it('covers the built-in guard rails', () => {
    for (const pattern of [
      '**/migrations/**',
      '**/migration/**',
      '**/*.sql',
      '**/auth/**',
      '**/security/**',
      '**/*secret*',
      '**/.env*',
      '**/*.config.*',
      '**/config/**',
      '.github/workflows/**',
      '**/Dockerfile',
      'package.json',
      '**/package-lock.json'
    ]) {
      expect(DEFAULT_RISK_PATTERNS).toContain(pattern)
    }
  })
})

describe('assessRisk', () => {
  it('is not risky for a small change outside the guarded paths', () => {
    expect(assessRisk({ files: ['src/app.ts', 'src/app.test.ts'], linesChanged: 10 }, NOW)).toEqual({
      risky: false,
      reasons: [],
      at: NOW
    })
  })

  it('names each matching file, including Windows spellings', () => {
    const risk = assessRisk({ files: ['db/migrations/001.sql', 'src\\auth\\login.ts'], linesChanged: 4 }, NOW)
    expect(risk.risky).toBe(true)
    expect(risk.reasons).toEqual(['touches db/migrations/001.sql', 'touches src\\auth\\login.ts'])
  })

  it('lists at most five files and then "and N more"', () => {
    const files = [
      'package.json',
      'db/one.sql',
      'db/two.sql',
      'src/auth/a.ts',
      'src/security/b.ts',
      'docs/.env.example'
    ]
    const risk = assessRisk({ files, linesChanged: 1 }, NOW)
    expect(risk.reasons).toEqual([
      'touches package.json',
      'touches db/one.sql',
      'touches db/two.sql',
      'touches src/auth/a.ts',
      'touches src/security/b.ts',
      'and 1 more'
    ])
  })

  it('counts a file once however it is spelled, and ignores blanks', () => {
    const risk = assessRisk({ files: ['package.json', './package.json', '  ', 'package.json'], linesChanged: 1 }, NOW)
    expect(risk.reasons).toEqual(['touches package.json'])
  })

  it('flags a large diff and a third attempt, in that order', () => {
    expect(assessRisk({ files: ['src/a.ts'], linesChanged: RISK_LINES_MAX }, NOW).reasons).toEqual([])
    expect(assessRisk({ files: ['src/a.ts'], linesChanged: RISK_LINES_MAX + 1 }, NOW).reasons).toEqual([
      `${RISK_LINES_MAX + 1} lines changed`
    ])
    expect(assessRisk({ files: ['src/a.ts'], linesChanged: 1, attempt: 2 }, NOW).reasons).toEqual([])
    expect(assessRisk({ files: ['src/a.ts'], linesChanged: 1, attempt: 3 }, NOW).reasons).toEqual(['attempt 3'])
    expect(assessRisk({ files: ['package.json'], linesChanged: 500, attempt: 3 }, NOW).reasons).toEqual([
      'touches package.json',
      '500 lines changed',
      'attempt 3'
    ])
  })

  it('adds the person’s own patterns to the built-in ones', () => {
    expect(assessRisk({ files: ['docs/legal/terms.md'], linesChanged: 1 }, NOW).risky).toBe(false)
    expect(
      assessRisk({ files: ['docs/legal/terms.md'], linesChanged: 1, patterns: ['docs/**'] }, NOW).reasons
    ).toEqual(['touches docs/legal/terms.md'])
    expect(assessRisk({ files: ['package.json'], linesChanged: 1, patterns: ['docs/**'] }, NOW).risky).toBe(true)
  })
})
