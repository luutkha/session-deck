import { afterEach, describe, expect, it } from 'vitest'
import { createMcpHttpServer, type McpHttpServer } from './mcpHttpServer'

const TOKEN = 'secret-token'
let server: McpHttpServer | null = null

async function start(): Promise<string> {
  server = createMcpHttpServer({
    token: TOKEN,
    tools: () => [{ name: 'hello', description: 'Says hello', inputSchema: { type: 'object' }, run: async () => 'hello!' }]
  })
  const { port } = await server.start()
  return `http://127.0.0.1:${port}`
}

function post(url: string, body: unknown, token: string | null = TOKEN): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token !== null ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  })
}

afterEach(async () => {
  await server?.stop()
  server = null
})

describe('createMcpHttpServer', () => {
  it('answers a tools/call with JSON on POST /mcp', async () => {
    const base = await start()
    const response = await post(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hello' } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'hello!' }] } })
  })

  it('accepts a notification with 202 and no body', async () => {
    const base = await start()
    const response = await post(`${base}/mcp`, { jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(response.status).toBe(202)
    expect(await response.text()).toBe('')
  })

  it('rejects a missing or wrong token, GET, and other paths', async () => {
    const base = await start()
    expect((await post(`${base}/mcp`, {}, null)).status).toBe(401)
    expect((await post(`${base}/mcp`, {}, 'wrong-token!')).status).toBe(401)
    expect((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(405)
    expect((await post(`${base}/other`, {})).status).toBe(404)
  })

  it('D147: tells a Jarvis token from an outside token and serves tools by caller', async () => {
    const seen: (string | undefined)[] = []
    server = createMcpHttpServer({
      token: TOKEN,
      externalToken: 'outside-token',
      tools: (_headers, caller) => {
        seen.push(caller)
        return [
          {
            name: 'hello',
            description: 'Says hello',
            inputSchema: { type: 'object' },
            run: async () => `caller=${caller ?? 'none'}`
          }
        ]
      }
    })
    const { port } = await server.start()
    const base = `http://127.0.0.1:${port}/mcp`
    const jarvis = await post(base, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hello' } }, TOKEN)
    expect(await jarvis.json()).toMatchObject({ result: { content: [{ text: 'caller=jarvis' }] } })
    const outside = await post(base, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hello' } }, 'outside-token')
    expect(await outside.json()).toMatchObject({ result: { content: [{ text: 'caller=external' }] } })
    expect((await post(base, { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }, 'wrong-token')).status).toBe(401)
    expect(seen).toEqual(['jarvis', 'external'])
  })

  it('D147: names a blocked tool in the refusal when the caller may not use it', async () => {
    server = createMcpHttpServer({
      token: TOKEN,
      externalToken: 'outside-token',
      tools: (_headers, caller) =>
        caller === 'external'
          ? []
          : [{ name: 'hidden', description: 'Hidden tool', inputSchema: { type: 'object' }, run: async () => 'ok' }],
      deniedTools: (_headers, caller) => (caller === 'external' ? new Set(['hidden']) : new Set())
    })
    const { port } = await server.start()
    const base = `http://127.0.0.1:${port}/mcp`
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hidden' } }
    const answer = await (await post(base, body, 'outside-token')).json()
    expect(answer.error.message).toContain('This action is not allowed for external MCP: hidden')
    expect(answer.error.message).toContain('Settings > MCP')
    expect((await post(base, body, TOKEN)).status).toBe(200)
  })

  it('D147: reads a getter token on every request, so rotating it needs no restart', async () => {
    let external = 'first-token'
    server = createMcpHttpServer({
      token: TOKEN,
      externalToken: () => external,
      tools: () => [{ name: 'hello', description: 'Says hello', inputSchema: { type: 'object' }, run: async () => 'ok' }]
    })
    const { port } = await server.start()
    const base = `http://127.0.0.1:${port}/mcp`
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hello' } }
    expect((await post(base, body, 'first-token')).status).toBe(200)
    external = 'second-token'
    expect((await post(base, body, 'first-token')).status).toBe(401)
    expect((await post(base, body, 'second-token')).status).toBe(200)
  })

  it('D147: uses the preferred port, falls back to a free port when it is busy, and rebinds after stop', async () => {
    const tool = [{ name: 'hello', description: 'Says hello', inputSchema: { type: 'object' }, run: async () => 'ok' }]
    const first = createMcpHttpServer({ token: TOKEN, tools: () => tool })
    const { port: busyPort } = await first.start()
    expect(busyPort).toBeGreaterThan(0)
    const second = createMcpHttpServer({ token: TOKEN, port: busyPort, tools: () => tool })
    const { port: fallbackPort } = await second.start()
    expect(fallbackPort).not.toBe(busyPort)
    const answer = await post(`http://127.0.0.1:${fallbackPort}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hello' } })
    expect(answer.status).toBe(200)
    const third = createMcpHttpServer({ token: TOKEN, tools: () => tool })
    await expect(third.start(busyPort, false)).rejects.toThrow(/EADDRINUSE/)
    await first.stop()
    await second.stop()
    const { port: rebound } = await second.start(busyPort)
    expect(rebound).toBe(busyPort)
    await second.stop()
  })
})
