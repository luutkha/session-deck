import { describe, expect, it, vi } from 'vitest'
import { createDefaultIo } from './io'

/** D105: proves the real Office IO writes through the atomic helper (temp file + rename), not file.writeFile. */
const { writeFileAtomicMock } = vi.hoisted(() => ({
  writeFileAtomicMock: vi.fn(async (_path: string, _text: string): Promise<void> => undefined)
}))
vi.mock('../safeFile', () => ({ writeFileAtomic: writeFileAtomicMock }))

describe('createDefaultIo writeFile', () => {
  it('writes every Office file through the atomic helper', async () => {
    const io = createDefaultIo('1.0.0')
    await io.writeFile('C:\\office\\tasks.json', '{"version":1}')
    expect(writeFileAtomicMock).toHaveBeenCalledWith('C:\\office\\tasks.json', '{"version":1}')
  })
})
