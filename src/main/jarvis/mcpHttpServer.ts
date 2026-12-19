// Jarvis's MCP endpoint (D53): POST /mcp on 127.0.0.1, "Authorization: Bearer <token>" required.
// D147: the same always-on server also accepts the outside agents' token (Settings > MCP); the caller decides
// which tools are served. Streamable HTTP without the optional event stream: every request is answered with plain
// JSON, GET gets 405.
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { timingSafeEqual } from 'node:crypto'
import { MCP_ENDPOINT_PATH } from '../../shared/externalMcp'
import { handleMcpBody, type McpTool } from './mcpProtocol'

export const MCP_PATH = MCP_ENDPOINT_PATH
const MAX_BODY_BYTES = 1024 * 1024

/** D147: who a request's bearer token belongs to: Jarvis itself or an outside agent. */
export type McpCaller = 'jarvis' | 'external'

export interface McpHttpServer {
  /**
   * Starts listening; `preferredPort` (or the factory's `port`) is tried first. A busy port falls back to a free one
   * unless `allowFallback` is false, in which case the EADDRINUSE error is passed on.
   */
  start(preferredPort?: number, allowFallback?: boolean): Promise<{ readonly port: number }>
  stop(): Promise<void>
}

export interface McpHttpServerOptions {
  readonly token: string
  /** D147: the outside agents' token (a getter, so rotating it needs no restart). */
  readonly externalToken?: string | (() => string)
  /** D101/D147: the request headers and the caller kind are passed so the served tool list can follow them. */
  readonly tools: (headers?: IncomingHttpHeaders, caller?: McpCaller) => readonly McpTool[]
  /** D147: tool names hidden from this caller, so a call to one gets a clear refusal instead of "Unknown tool". */
  readonly deniedTools?: (headers?: IncomingHttpHeaders, caller?: McpCaller) => ReadonlySet<string>
  readonly version?: string
  /** D147: preferred port when `start()` gets no argument (0 = any free port). */
  readonly port?: number
}

function sameToken(expected: string, header: string | undefined): boolean {
  if (expected.length === 0 || header === undefined || !header.startsWith('Bearer ')) return false
  const given = Buffer.from(header.slice('Bearer '.length), 'utf8')
  const wanted = Buffer.from(expected, 'utf8')
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (res.writableEnded) return
  res.statusCode = status
  if (body === undefined) {
    res.end()
    return
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.removeAllListeners('data')
        req.resume()
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(null))
  })
}

export function createMcpHttpServer(options: McpHttpServerOptions): McpHttpServer {
  let server: Server | null = null
  const sockets = new Set<Socket>()

  function externalTokenValue(): string {
    const value = options.externalToken
    if (value === undefined) return ''
    return typeof value === 'function' ? value() : value
  }

  /** The caller a request's Authorization header names, or null (401). Jarvis is checked first. */
  function callerOf(header: string | undefined): McpCaller | null {
    if (sameToken(options.token, header)) return 'jarvis'
    if (sameToken(externalTokenValue(), header)) return 'external'
    return null
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0]
    if (path !== MCP_PATH) return send(res, 404, { error: 'Not found' })
    const caller = callerOf(req.headers.authorization)
    if (caller === null) return send(res, 401, { error: 'Unauthorized' })
    // No server-to-client stream and no session to end: the client falls back to plain request/response.
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      return send(res, 405, { error: 'Method not allowed' })
    }
    const body = await readBody(req)
    if (body === null) return send(res, 413, { error: 'Payload too large' })
    const answer = await handleMcpBody(
      body,
      options.tools(req.headers, caller),
      options.version,
      options.deniedTools?.(req.headers, caller)
    )
    if (answer === null) return send(res, 202)
    send(res, 200, answer)
  }

  function listeningServer(): Server {
    const created = createServer((req, res) => {
      handle(req, res).catch(() => send(res, 500, { error: 'Internal error' }))
    })
    created.on('connection', (socket: Socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    return created
  }

  function listen(created: Server, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        created.removeListener('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        created.removeListener('error', onError)
        // Keep a listener after startup: a late server error must not become an uncaught exception.
        created.on('error', () => undefined)
        const address = created.address()
        if (address === null || typeof address === 'string') {
          reject(new Error('MCP server has no port'))
          return
        }
        resolve(address.port)
      }
      created.once('error', onError)
      created.once('listening', onListening)
      created.listen(port, '127.0.0.1')
    })
  }

  async function bind(port: number): Promise<{ readonly port: number }> {
    const created = listeningServer()
    const bound = await listen(created, port)
    server = created
    return { port: bound }
  }

  return {
    async start(preferredPort?: number, allowFallback = true): Promise<{ readonly port: number }> {
      const preferred = preferredPort ?? options.port ?? 0
      if (preferred > 0) {
        try {
          return await bind(preferred)
        } catch (error) {
          // Another process (or a second SessionDeck) holds the port: any free port keeps the endpoint working.
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || !allowFallback) throw error
        }
      }
      return bind(0)
    },

    stop(): Promise<void> {
      return new Promise((resolve) => {
        const current = server
        server = null
        if (current === null) {
          resolve()
          return
        }
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        current.close(() => resolve())
      })
    }
  }
}
