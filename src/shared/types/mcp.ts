// Shared contract: the MCP endpoint settings (D147: the port, the allow-list).
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.


/** D147: MCP endpoint settings (Settings > MCP). */
export interface McpSettings {
  /** Port the endpoint tries first (1024..65535); a busy port falls back to a free one. */
  readonly port: number
  /** True = every tool is allowed for outside agents (the default, full Jarvis permission). */
  readonly allowAll: boolean
  /** Tool names outside agents may call when allowAll is false. */
  readonly allowedTools: readonly string[]
}
