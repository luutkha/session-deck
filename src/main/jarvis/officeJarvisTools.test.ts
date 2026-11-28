// Office mode (D103): unit tests for Jarvis's two Office knowledge tools. Office is looked up at call time, because it
// is created after Jarvis; the tools only trim what the model gave and hand it to OfficeKnowledgeApi.
import { describe, expect, it, vi } from 'vitest'
import type { OfficeKnowledgeApi } from '../office/officeContract'
import { createOfficeJarvisTools } from './officeJarvisTools'

function setup() {
  const startBuild = vi.fn(async (folder: string): Promise<string> => `instructions for ${folder}`)
  const finishBuild = vi.fn(
    async (folder: string, summary: string): Promise<string> => `saved ${folder} (${String(summary.length)} chars)`
  )
  const api: OfficeKnowledgeApi = { startBuild, finishBuild }
  const tools = createOfficeJarvisTools(() => api)
  const build = tools.find((tool) => tool.name === 'office_build_knowledge')
  const done = tools.find((tool) => tool.name === 'office_knowledge_done')
  if (build === undefined || done === undefined) throw new Error('the two Office tools are missing')
  return { tools, api, startBuild, finishBuild, build, done }
}

describe('createOfficeJarvisTools', () => {
  it('has the two knowledge tools', () => {
    const { tools } = setup()
    expect(tools.map((tool) => tool.name)).toEqual(['office_build_knowledge', 'office_knowledge_done'])
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(20)
      expect(tool.inputSchema).toMatchObject({ type: 'object' })
    }
  })

  it('starts a build with the trimmed folder and returns the instructions', async () => {
    const { build, startBuild } = setup()
    const answer = await build.run({ folder: '  C:\\work\\app  ' })
    expect(answer).toBe('instructions for C:\\work\\app')
    expect(startBuild).toHaveBeenCalledTimes(1)
    expect(startBuild.mock.calls[0]?.[0]).toBe('C:\\work\\app')
  })

  it('finishes a build with the trimmed folder and summary', async () => {
    const { done, finishBuild } = setup()
    const answer = await done.run({ folder: ' C:\\work\\app ', summary: '  Wrote the schema notes.  ' })
    expect(answer).toBe('saved C:\\work\\app (23 chars)')
    expect(finishBuild).toHaveBeenCalledTimes(1)
    expect(finishBuild.mock.calls[0]).toEqual(['C:\\work\\app', 'Wrote the schema notes.'])
  })

  it('clips the summary to 2000 characters', async () => {
    const { done, finishBuild } = setup()
    await done.run({ folder: 'C:\\work\\app', summary: 's'.repeat(2500) })
    const saved = finishBuild.mock.calls[0]?.[1]
    expect(saved).toHaveLength(2000)
    expect(saved?.endsWith('s')).toBe(true)
  })

  it('keeps a summary of exactly 2000 characters', async () => {
    const { done, finishBuild } = setup()
    await done.run({ folder: 'C:\\work\\app', summary: 's'.repeat(2000) })
    expect(finishBuild.mock.calls[0]?.[1]).toHaveLength(2000)
  })

  it('needs both arguments', async () => {
    const { build, done, startBuild, finishBuild } = setup()
    await expect(build.run({})).rejects.toThrow('"folder" is required.')
    await expect(done.run({ folder: 'C:\\work\\app' })).rejects.toThrow('"summary" is required.')
    expect(startBuild).not.toHaveBeenCalled()
    expect(finishBuild).not.toHaveBeenCalled()
  })

  it('says Office is not running when it is missing', async () => {
    const tools = createOfficeJarvisTools(() => undefined)
    const build = tools.find((tool) => tool.name === 'office_build_knowledge')
    const done = tools.find((tool) => tool.name === 'office_knowledge_done')
    await expect(build?.run({ folder: 'C:\\work\\app' })).rejects.toThrow('Office mode is not running.')
    await expect(done?.run({ folder: 'C:\\work\\app', summary: 'done' })).rejects.toThrow(
      'Office mode is not running.'
    )
  })

  it('looks Office up on every call, so a later Office is found', async () => {
    let api: OfficeKnowledgeApi | undefined
    const tools = createOfficeJarvisTools(() => api)
    const build = tools[0]
    await expect(build.run({ folder: 'C:\\work\\app' })).rejects.toThrow('Office mode is not running.')

    const startBuild = vi.fn(async (folder: string): Promise<string> => `ready ${folder}`)
    api = { startBuild, finishBuild: async () => 'done' }
    expect(await build.run({ folder: 'C:\\work\\app' })).toBe('ready C:\\work\\app')
    expect(startBuild).toHaveBeenCalledTimes(1)
  })
})
