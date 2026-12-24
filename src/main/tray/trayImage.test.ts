import { describe, expect, it, vi } from 'vitest'

const createFromBuffer = vi.fn((_buf: Buffer, opts: { scaleFactor: number }) => ({ isEmpty: () => false, scaleFactor: opts.scaleFactor }))
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: (b: Buffer, o: { scaleFactor: number }) => createFromBuffer(b, o) } }))
vi.mock('node:fs', () => ({ readFileSync: (p: string) => { if (p.includes('missing')) throw new Error('ENOENT'); return Buffer.from('png') } }))

const { trayImageFor, trayScaleFactor } = await import('./trayImage')

describe('trayImageFor (D123)', () => {
  it('loads the 32 px file as a @2x image on macOS, so it is 16 pt in the menu bar', () => {
    expect(trayScaleFactor('darwin')).toBe(2)
    const image = trayImageFor('/app/build/tray.png', 'darwin') as unknown as { scaleFactor: number }
    expect(image.scaleFactor).toBe(2)
  })

  it('passes the path unchanged on Windows and Linux', () => {
    expect(trayScaleFactor('win32')).toBeNull()
    expect(trayImageFor('C:\\app\\tray.png', 'win32')).toBe('C:\\app\\tray.png')
    expect(trayImageFor('/app/tray.png', 'linux')).toBe('/app/tray.png')
  })

  it('falls back to the path when the file cannot be read', () => {
    expect(trayImageFor('/missing/tray.png', 'darwin')).toBe('/missing/tray.png')
  })
})
