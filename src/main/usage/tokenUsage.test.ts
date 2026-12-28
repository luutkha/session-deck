import { describe, expect, it } from 'vitest'
import { buildTokenReport, createTokenUsage, parseUsageLines, type UsageEntry } from './tokenUsage'

const at = (d: number, h = 10): number => new Date(2026, 11, d, h).getTime()
const line = (id: string, ts: number, usage: Record<string, number>, model = 'claude-opus-5-5'): string =>
  JSON.stringify({ type: 'assistant', timestamp: new Date(ts).toISOString(), message: { id, model, usage } })

describe('token usage (D123 #13)', () => {
  it('counts a reply once even when Claude wrote it on several lines', () => {
    const text = [
      line('m1', at(27), { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 }),
      line('m1', at(27), { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 }),
      line('m2', at(28), { input_tokens: 1, output_tokens: 3 }, '<synthetic>'),
      JSON.stringify({ type: 'user', message: { content: 'hi usage' } }),
      'not json "usage" "assistant"'
    ].join('\n')
    const entries = parseUsageLines(text)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ id: 'm1', input: 2, output: 10, cacheRead: 100, cacheWrite: 5, model: 'claude-opus-5-5' })
    expect(entries[1]?.model).toBe('unknown')
  })

  it('sums by day, session and model inside the window', () => {
    const e = (id: string, d: number, output: number, model = 'opus'): UsageEntry => ({ id, at: at(d), model, input: 1, output, cacheRead: 0, cacheWrite: 0 })
    const report = buildTokenReport(new Map([
      ['s1', [e('a', 28, 10), e('b', 27, 5, 'sonnet'), e('old', 1, 999)]],
      ['s2', [e('c', 28, 100)]],
      ['s3', []]
    ]), at(28, 12), 3)
    expect(report.days.map((d) => d.output)).toEqual([0, 5, 110])
    expect(report.sessions.map((s) => [s.sessionId, s.output])).toEqual([['s2', 100], ['s1', 15]])
    expect(report.models.map((m) => m.model)).toEqual(['opus', 'sonnet'])
  })

  it('finds the transcripts, caches unchanged files and skips huge ones', async () => {
    let reads = 0
    const files: Record<string, { text: string; size: number }> = {
      '/c/projects/p/conv-1.jsonl': { text: line('m1', at(28), { output_tokens: 7 }), size: 10 },
      '/c/projects/p/conv-2.jsonl': { text: '', size: 60 * 1024 * 1024 }
    }
    const usage = createTokenUsage({
      configDir: () => '/c',
      readdir: async (dir) => (dir === '/c/projects' ? ['p'] : ['conv-1.jsonl', 'conv-2.jsonl', 'x.txt']),
      stat: async (f) => (files[f] ? { size: files[f].size, mtimeMs: 1 } : null),
      readFile: async (f) => { reads += 1; return files[f]?.text ?? '' },
      now: () => at(28, 12)
    })
    const sessions = [{ id: 's1', conversationId: 'conv-1' }, { id: 's2', conversationId: 'conv-2' }, { id: 's3', conversationId: 'none' }]
    const first = await usage.report(sessions, 7)
    expect(first.sessions).toEqual([{ sessionId: 's1', input: 0, output: 7, cacheRead: 0, cacheWrite: 0 }])
    expect(first.skipped).toBe(1)
    await usage.report(sessions, 7)
    expect(reads).toBe(1)
  })
})
