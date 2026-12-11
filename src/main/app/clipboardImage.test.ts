import { describe, expect, it, vi, beforeEach } from 'vitest'

const readImage = vi.fn()
const readText = vi.fn()
const write = vi.fn()
const createFromBuffer = vi.fn()

vi.mock('electron', () => ({
  clipboard: {
    readImage: (): unknown => readImage(),
    readText: (): string => readText(),
    write: (payload: unknown): void => write(payload)
  },
  nativeImage: {
    createFromBuffer: (buf: Buffer): unknown => createFromBuffer(buf)
  }
}))

vi.mock('node:fs', () => ({
  writeFileSync: vi.fn()
}))

describe('clipboardImage (D128)', () => {
  beforeEach(() => {
    readImage.mockReset()
    readText.mockReset()
    write.mockReset()
    createFromBuffer.mockReset()
  })

  it('prepareClipboardImageAsPng rewrites a non-empty image as PNG-only', async () => {
    const pngBytes = Buffer.from([1, 2, 3])
    const source = { isEmpty: (): boolean => false, toPNG: (): Buffer => pngBytes }
    const rewritten = { isEmpty: (): boolean => false }
    readImage.mockReturnValue(source)
    createFromBuffer.mockReturnValue(rewritten)
    const { prepareClipboardImageAsPng } = await import('./clipboardImage')
    expect(prepareClipboardImageAsPng()).toBe(true)
    expect(createFromBuffer).toHaveBeenCalledWith(pngBytes)
    expect(write).toHaveBeenCalledWith({ image: rewritten })
  })

  it('prepareClipboardImageAsPng is false when the clipboard has no image', async () => {
    readImage.mockReturnValue({ isEmpty: (): boolean => true, toPNG: (): Buffer => Buffer.alloc(0) })
    const { prepareClipboardImageAsPng } = await import('./clipboardImage')
    expect(prepareClipboardImageAsPng()).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('clipboardHasImageOnly needs image pixels and no text', async () => {
    readImage.mockReturnValue({ isEmpty: (): boolean => false })
    readText.mockReturnValue('')
    const { clipboardHasImageOnly } = await import('./clipboardImage')
    expect(clipboardHasImageOnly()).toBe(true)
    readText.mockReturnValue('hi')
    expect(clipboardHasImageOnly()).toBe(false)
  })
})
