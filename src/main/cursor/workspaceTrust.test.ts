import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cursorTrustMarkerPath, cursorWorkspaceSlug, ensureCursorWorkspaceTrusted } from './workspaceTrust'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('cursor workspace trust', () => {
  it('slugs a path by collapsing non-alphanumerics into dashes', () => {
    expect(cursorWorkspaceSlug(resolve('/a/b c/d_e'))).toMatch(/a-b-c-d-e$/)
    expect(cursorWorkspaceSlug(resolve('/a/b'))).not.toMatch(/^-|-$/)
  })

  it('places the marker under projects/<slug>', () => {
    const marker = cursorTrustMarkerPath('/cfg', '/x/y')
    expect(marker).toContain(join('projects'))
    expect(marker.endsWith('.workspace-trusted')).toBe(true)
  })

  it('writes the marker and never throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sd-cursor-trust-'))
    dirs.push(dir)
    ensureCursorWorkspaceTrusted(join(dir, 'proj'), join(dir, 'cfg'))
    const text = readFileSync(cursorTrustMarkerPath(join(dir, 'cfg'), join(dir, 'proj')), 'utf8')
    expect(JSON.parse(text).workspacePath).toBe(resolve(join(dir, 'proj')))
    expect(() => ensureCursorWorkspaceTrusted('x', join(dir, 'cfg', '.workspace-trusted-is-a-file\0bad'))).not.toThrow()
  })
})
