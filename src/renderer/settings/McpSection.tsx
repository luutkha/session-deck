// D147: Settings > MCP. The endpoint is always on while SessionDeck runs; this page shows its address and the
// outside agents' token, sets the port (applied live) and chooses which actions that token may use.
import { useEffect, useState, type ReactElement } from 'react'
import { Copy, Plug } from 'lucide-react'
import type { AppSettings, JarvisMcpInfo } from '../../shared/types'
import {
  claudeCodeMcpCommand,
  mcpClientConfigText,
  MCP_PORT_MAX,
  MCP_PORT_MIN
} from '../../shared/externalMcp'
import { errorMessage } from '../../shared/guards'
import type { SessionActions } from '../state/useSessionStore'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  allowedNames,
  commitPort,
  filterTools,
  groupTools,
  mcpStatusText,
  presetActive,
  presetPatch,
  toggleGroup,
  toggleTool,
  type AllowPatch,
  type McpPreset
} from './mcpSettingsLogic'

export const MCP_HELP =
  'While SessionDeck is open, another agent (Claude Code, OpenCode, Cursor, any MCP client) can control this app through this endpoint. It offers the same tools as Jarvis; this page sets the port and what the outside token may do.'
export const MCP_PRESETS: readonly { readonly id: McpPreset; readonly label: string }[] = [
  { id: 'all', label: 'Allow all' },
  { id: 'readonly', label: 'Read-only' },
  { id: 'none', label: 'None' }
]
/** While the server starts with the app, the page asks again this often (at most this many times). */
const POLL_MS = 700
const POLL_MAX_TRIES = 40

export interface McpSectionProps {
  readonly settings: AppSettings
  readonly actions: Pick<SessionActions, 'updateSettings'>
}

/** The bridge is absent in plain vite dev and in the SSR tests, so every call goes through this guard. */
function apiOrNull(): Window['api'] | null {
  return typeof window !== 'undefined' && typeof window.api?.jarvisMcpInfo === 'function' ? window.api : null
}

export function McpSection({ settings, actions }: McpSectionProps): ReactElement {
  const [info, setInfo] = useState<JarvisMcpInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [portText, setPortText] = useState<string>(String(settings.mcp.port))
  const [portMessage, setPortMessage] = useState<string | null>(null)
  const [portError, setPortError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')

  useEffect((): void => {
    setPortText(String(settings.mcp.port))
  }, [settings.mcp.port])

  useEffect((): (() => void) | undefined => {
    const api = apiOrNull()
    if (api === null) return undefined
    let cancelled = false
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = (): void => {
      api
        .jarvisMcpInfo()
        .then((next: JarvisMcpInfo): void => {
          if (cancelled) return
          setInfo(next)
          setLoadError(null)
          if (!next.running && tries < POLL_MAX_TRIES) {
            tries += 1
            timer = setTimeout(load, POLL_MS)
          }
        })
        .catch((error: unknown): void => {
          if (!cancelled) setLoadError(errorMessage(error))
        })
    }
    load()
    return (): void => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [])

  async function copy(key: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
    } catch {
      // The clipboard can be unavailable (no focus); the button then stays as it was instead of claiming success.
      setCopied(null)
    }
  }

  async function applyPort(): Promise<void> {
    const api = apiOrNull()
    if (api === null) return
    const result = commitPort(portText)
    if (result.port === null) {
      setPortError(result.error)
      return
    }
    setBusy(true)
    setPortError(null)
    setPortMessage(null)
    setActionError(null)
    try {
      if (result.port !== settings.mcp.port) await actions.updateSettings({ mcp: { port: result.port } })
      const next = await api.jarvisMcpApply()
      setInfo(next)
      setPortMessage(
        !next.running
          ? 'The MCP server is not running yet.'
          : next.portBusy
            ? `Port ${next.configuredPort} is in use. Still listening on ${next.url}.`
            : `Listening on ${next.url}.`
      )
    } catch (err: unknown) {
      setPortError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function rotateToken(): Promise<void> {
    const api = apiOrNull()
    if (api === null) return
    setBusy(true)
    setActionError(null)
    try {
      const next = await api.jarvisMcpRotateToken()
      setInfo(next)
      setPortMessage('New token created. Update your outside clients; the old token stops working.')
    } catch (err: unknown) {
      setActionError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function saveAllow(patch: AllowPatch): Promise<void> {
    setActionError(null)
    try {
      await actions.updateSettings({ mcp: patch })
    } catch (err: unknown) {
      setActionError(errorMessage(err))
    }
  }

  const tools = info?.tools ?? []
  const groups = groupTools(tools)
  const allowed = allowedNames(settings.mcp, tools)
  const activePreset = presetActive(settings.mcp, tools)
  const summary = settings.mcp.allowAll
    ? `All ${tools.length} actions allowed.`
    : `${allowed.size} of ${tools.length} actions allowed.`

  return (
    <div className="flex flex-col gap-4" data-mcp="">
      <div className="flex flex-col gap-1.5" data-mcp-status="">
        <div className="flex items-center gap-2">
          <Plug className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="text-[13px] font-medium text-foreground">MCP endpoint</span>
          <span
            className="rounded-full border border-border/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
            data-mcp-state=""
          >
            {info?.running === true ? 'Running' : 'Starting'}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">{MCP_HELP}</p>
        <p
          role="status"
          data-mcp-status-text=""
          className={info?.portBusy === true ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
        >
          {mcpStatusText(info)}
        </p>
        {info?.running === true ? (
          <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-border/60 bg-background/60 px-2 py-1">
            <code className="min-w-0 flex-1 truncate text-[11px] text-foreground" data-mcp-url="" title={info.url}>
              {info.url}
            </code>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="shrink-0"
              data-mcp-copy="url"
              onClick={(): void => void copy('url', info.url)}
            >
              <Copy aria-hidden="true" />
              {copied === 'url' ? 'Copied' : 'Copy URL'}
            </Button>
          </div>
        ) : null}
      </div>

      {loadError !== null || actionError !== null ? (
        <p role="alert" data-mcp-error="" className="text-xs text-destructive">
          {loadError ?? actionError}
        </p>
      ) : null}

      <Separator />

      <div className="flex flex-col gap-1">
        <Label htmlFor="mcp-port" className="text-[13px] font-medium text-foreground">
          Port
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="mcp-port"
            type="number"
            inputMode="numeric"
            min={MCP_PORT_MIN}
            max={MCP_PORT_MAX}
            value={portText}
            onChange={(event): void => setPortText(event.target.value)}
            onKeyDown={(event): void => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void applyPort()
              }
            }}
            aria-label="MCP port"
            aria-invalid={portError !== null}
            data-mcp-port=""
            className="h-8 w-24 text-xs tabular-nums"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            data-mcp-apply=""
            onClick={(): void => void applyPort()}
          >
            Apply
          </Button>
        </div>
        {portError !== null ? (
          <p role="alert" className="text-xs text-destructive">
            {portError}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Default 47321. A busy port falls back to a free one. Applying rebinds the endpoint now; a running Jarvis
            picks up the new port at its next restart.
          </p>
        )}
        {portMessage !== null ? (
          <p role="status" data-mcp-port-message="" className="text-xs text-muted-foreground">
            {portMessage}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="mcp-token" className="text-[13px] font-medium text-foreground">
          Token for outside agents
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id="mcp-token"
            readOnly
            value={info?.token ?? ''}
            onFocus={(event): void => event.currentTarget.select()}
            placeholder={info === null ? 'Loading…' : ''}
            aria-label="MCP token"
            data-mcp-token=""
            className="h-8 min-w-0 flex-1 font-mono text-[11px]"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={info === null}
            data-mcp-copy="token"
            onClick={(): void => void copy('token', info?.token ?? '')}
          >
            <Copy aria-hidden="true" />
            {copied === 'token' ? 'Copied' : 'Copy token'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={busy}
            data-mcp-rotate=""
            onClick={(): void => void rotateToken()}
          >
            New token
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Stable between launches. Jarvis&apos;s own token is separate and always has every tool. Any local process with
          this token can use the actions allowed below.
        </p>
      </div>

      <Separator />

      <div className="flex flex-col gap-2" data-mcp-actions="">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-[13px] font-medium text-foreground">Allowed actions for MCP</Label>
          <div className="flex items-center gap-1.5">
            {MCP_PRESETS.map((preset) => (
              <Button
                key={preset.id}
                type="button"
                variant={activePreset === preset.id ? 'secondary' : 'outline'}
                size="xs"
                aria-pressed={activePreset === preset.id}
                disabled={info === null}
                data-mcp-preset={preset.id}
                onClick={(): void => void saveAllow(presetPatch(tools, preset.id))}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
        <p className="text-xs text-muted-foreground" data-mcp-summary="">
          {info === null ? 'Loading actions…' : summary}
        </p>
        <Input
          type="text"
          value={query}
          onChange={(event): void => setQuery(event.target.value)}
          placeholder="Search actions"
          aria-label="Search MCP actions"
          data-mcp-search=""
          className="h-8 text-xs"
        />
        {info !== null && groups.length === 0 ? (
          <p className="text-xs text-muted-foreground">No action matches.</p>
        ) : null}
        {groups.map((group): ReactElement | null => {
          const allowedInGroup = group.tools.filter((tool) => allowed.has(tool.name)).length
          const groupChecked =
            allowedInGroup === group.tools.length
              ? true
              : allowedInGroup === 0
                ? false
                : ('indeterminate' as const)
          const visible = filterTools(group.tools, query)
          if (visible.length === 0) return null
          return (
            <div
              key={group.id}
              className="flex flex-col gap-1 rounded-md border border-border/60 p-2"
              data-mcp-group={group.id}
            >
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <Checkbox
                    checked={groupChecked}
                    onCheckedChange={(checked): void => {
                      void saveAllow(
                        toggleGroup(
                          settings.mcp,
                          tools,
                          group.tools.map((tool) => tool.name),
                          checked !== true
                        )
                      )
                    }}
                    aria-label={`Allow all ${group.label} actions`}
                    data-mcp-group-toggle={group.id}
                  />
                  {group.label}
                </label>
                <span className="text-[11px] text-muted-foreground">
                  {allowedInGroup}/{group.tools.length}
                </span>
              </div>
              <div className="flex flex-col gap-1 pl-6">
                {visible.map((tool): ReactElement => (
                  <label key={tool.name} className="flex items-start gap-2 py-0.5 text-xs">
                    <Checkbox
                      className="mt-0.5"
                      checked={allowed.has(tool.name)}
                      onCheckedChange={(checked): void => {
                        void saveAllow(toggleTool(settings.mcp, tools, tool.name, checked === true))
                      }}
                      aria-label={`Allow ${tool.name}`}
                      data-mcp-tool={tool.name}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-mono text-[11px] text-foreground">{tool.name}</span>
                      <span className="block text-[11px] text-muted-foreground">{tool.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )
        })}
      </div>

      <Separator />

      <div className="flex flex-col gap-2" data-mcp-clients="">
        <span className="text-[13px] font-medium text-foreground">Connect an agent</span>
        {info?.running === true ? (
          <>
            <div className="flex flex-col gap-1">
              <Label className="text-xs font-normal text-muted-foreground">Claude Code</Label>
              <pre
                data-mcp-snippet="claude"
                className="overflow-x-auto rounded-md border border-border/60 bg-background/60 px-2 py-1 font-mono text-[11px] whitespace-pre text-foreground"
              >
                {claudeCodeMcpCommand(info.url, info.token)}
              </pre>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="self-start"
                data-mcp-copy="claude"
                onClick={(): void => void copy('claude', claudeCodeMcpCommand(info.url, info.token))}
              >
                <Copy aria-hidden="true" />
                {copied === 'claude' ? 'Copied' : 'Copy command'}
              </Button>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs font-normal text-muted-foreground">JSON config (mcp.json)</Label>
              <pre
                data-mcp-snippet="json"
                className="max-h-48 overflow-auto rounded-md border border-border/60 bg-background/60 px-2 py-1 font-mono text-[11px] whitespace-pre text-foreground"
              >
                {mcpClientConfigText(info.url, info.token)}
              </pre>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="self-start"
                data-mcp-copy="json"
                onClick={(): void => void copy('json', mcpClientConfigText(info.url, info.token))}
              >
                <Copy aria-hidden="true" />
                {copied === 'json' ? 'Copied' : 'Copy JSON'}
              </Button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">The endpoint is starting…</p>
        )}
        <p className="text-xs text-muted-foreground">
          Loopback only (127.0.0.1). Tools that ask before acting still show their Yes/No dialog in the SessionDeck
          window; local cleanup actions run directly.
        </p>
      </div>
    </div>
  )
}
