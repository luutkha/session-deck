import { statSync } from 'node:fs'
import type { Session, ShellKind } from '../../shared/types'
import type { StartOptions } from '../pty/PtyManager'
import type { AttentionService } from '../attention'
import { chooseClaudeLaunch } from './claudeLaunch'
import { OPENCODE_PLUGIN_ENV_VAR, applyConfigPatch, opencodeSupportsStandalone } from '../opencode'
import { CURSOR_INSTALL_HINT, detectCursorCommand } from '../cursor/command'
import { ensureCursorWorkspaceTrusted } from '../cursor/workspaceTrust'
import { asCliCommand, commandOnPath } from './cliCommand'
import { cliAgentById, cliLaunchArgs, type CliAgentDef } from '../../shared/cliAgents'

export const YOLO_FLAG = '--dangerously-skip-permissions'

/** D53/D54: what a special session (Jarvis) adds to its launch: trusted Claude arguments, or OpenCode config keys. */
export interface LaunchExtras {
  readonly claudeArgs?: readonly string[]
  /** Top-level keys merged into the session's OPENCODE_CONFIG_CONTENT (e.g. mcp, instructions). */
  readonly opencodeConfig?: Readonly<Record<string, unknown>>
  /** D107: extra arguments for a Cursor session (e.g. --approve-mcps), before --resume. */
  readonly cursorArgs?: readonly string[]
}

/** Arguments that keep a shell interactive and quiet: no banner for PowerShell, nothing for cmd. */
const SHELL_ARGS: Record<ShellKind, readonly string[]> = {
  powershell: ['-NoLogo'],
  pwsh: ['-NoLogo'],
  cmd: []
}

function hasPermissionFlag(args: readonly string[]): boolean {
  return args.some((a) => a === YOLO_FLAG || a === '--permission-mode' || a.startsWith('--permission-mode=') || a === '--allow-dangerously-skip-permissions')
}

export const INITIAL_COLS = 120
export const INITIAL_ROWS = 30

/** Throws `Directory not found: <cwd>` when the session folder is missing or not a directory. */
export function validateCwd(cwd: string): void {
  let stats: ReturnType<typeof statSync>
  try {
    stats = statSync(cwd)
  } catch {
    throw new Error(`Directory not found: ${cwd}`)
  }
  if (!stats.isDirectory()) {
    throw new Error(`Directory not found: ${cwd}`)
  }
}

/**
 * Builds the pty launch options for `claude`. `everStarted` picks `--resume` (true) or `--session-id` (false).
 * A shell session starts a fresh `shell` program (there is no conversation to resume); `shell` is used only by it.
 */
export function buildStartOptions(
  session: Session,
  everStarted: boolean,
  attention: AttentionService,
  shell: ShellKind = 'powershell',
  /** D52: first start of a fork; see chooseClaudeLaunch. */
  forkFrom?: string,
  /** D53/D54: Jarvis's extra Claude arguments (MCP config, system prompt, model) or OpenCode config keys. */
  extras: LaunchExtras = {}
): StartOptions {
  if (session.agent === 'shell') {
    const cli = cliAgentById(session.cliAgent)
    return cli !== undefined ? buildCliAgentStartOptions(session, cli, attention, everStarted) : buildShellStartOptions(session, attention, shell)
  }
  if (session.agent === 'opencode') {
    return buildOpencodeStartOptions(session, attention, extras.opencodeConfig)
  }
  // Cursor has no claudeSessionId: this branch must come before the Claude launch (D81).
  if (session.agent === 'cursor') {
    return buildCursorStartOptions(session, attention, extras.cursorArgs)
  }
  const chosen = chooseClaudeLaunch({ claudeSessionId: session.claudeSessionId!, everStarted, ...(forkFrom !== undefined ? { forkFrom } : {}) })
  const userArgs = session.claudeArgs ?? []
  return {
    sessionId: session.id,
    cwd: session.cwd,
    // Sessions always run in yolo mode (no permission prompts) unless the user already chose a permission flag.
    claudeArgs: hasPermissionFlag(userArgs) ? userArgs : [YOLO_FLAG, ...userArgs],
    internalArgs: [...attention.claudeArgs(), ...chosen.args, ...(extras.claudeArgs ?? [])],
    // Any `opencode` started from this terminal loads the worker plugin and shows up as a read-only worker tab.
    env: { ...attention.envFor(session.id), ...attention.workerEnv() },
    cols: INITIAL_COLS,
    rows: INITIAL_ROWS
  }
}

/**
 * Builds the pty launch options for a plain shell (Code mode). A shell has no hooks, so only the worker env is set;
 * no Claude flags and no conversation id are used.
 */
export function buildShellStartOptions(
  session: Session,
  attention: AttentionService,
  shell: ShellKind
): StartOptions {
  return {
    sessionId: session.id,
    cwd: session.cwd,
    claudeArgs: [],
    internalArgs: [...SHELL_ARGS[shell]],
    command: shell,
    env: { ...attention.workerEnv() },
    cols: INITIAL_COLS,
    rows: INITIAL_ROWS
  }
}

/**
 * D92: one of the extra agent CLIs of the registry (shared/cliAgents.ts), started like a shell session: the agent's
 * command with its fixed arguments and its yolo arguments/env (copied from Orca). No hooks and no conversation id; an agent with `continueArgs` (Codex: `resume --last`, D100) continues the folder's last
 * conversation when the session is reopened: the session is a terminal (state shows "running"), and Jarvis can type into it and read its screen.
 */
export function buildCliAgentStartOptions(session: Session, cli: CliAgentDef, attention: AttentionService, resume = false): StartOptions {
  if (!commandOnPath(cli.command)) throw new Error(`${cli.label} CLI not found ("${cli.command}"). ${cli.installHint}`)
  return {
    sessionId: session.id,
    cwd: session.cwd,
    claudeArgs: [],
    internalArgs: [...cliLaunchArgs(cli, resume)],
    command: asCliCommand(cli.command),
    env: { ...attention.workerEnv(), ...cli.yoloEnv },
    cols: INITIAL_COLS,
    rows: INITIAL_ROWS
  }
}

/**
 * Builds the pty launch options for `opencode`. OpenCode sessions never prompt (the injected plugin config sets
 * permission "*": "allow"), so no Claude flags are used. On OpenCode v2.x `--standalone` gives the session a PRIVATE
 * OpenCode server that honors this process' injected plugin environment: by default the TUI would attach to a shared
 * background service, which reads its own (user-global) config and never sees the per-session plugins (v2.1.4).
 * The flag is feature-detected (`opencodeSupportsStandalone`, from `opencode --help`): older OpenCode (1.x) has no
 * `--standalone`, so it is launched without it instead of dying on an unknown flag. A new session starts
 * `opencode [--standalone]`; resume adds `-s <opencodeSessionId>` (valid on every version) when the conversation id
 * is known. The session's model travels in the OPENCODE_CONFIG_CONTENT value (`model` key), because the TUI CLI has
 * no --model flag — with one the process prints help and exits immediately ("ShowHelp: Help requested" on v2.1.4). The env carries BOTH plugins (report + worker), so child opencode processes of this
 * session show as worker tabs while the parent reports itself as the owner (see WorkerHub ownerProcs).
 */
export function buildOpencodeStartOptions(
  session: Session,
  attention: AttentionService,
  /** D54: extra top-level config keys (Jarvis on OpenCode: its MCP server and instructions). */
  configPatch?: Readonly<Record<string, unknown>>
): StartOptions {
  const internalArgs: string[] = []
  // Older OpenCode (v1.x) has no --standalone: it must be launched without it (feature-detected, not version-based).
  if (opencodeSupportsStandalone()) internalArgs.push('--standalone')
  if (session.opencodeSessionId !== undefined && session.opencodeSessionId.length > 0) {
    internalArgs.push('-s', session.opencodeSessionId)
  }
  const env: Record<string, string> = {
    ...attention.envFor(session.id),
    // D79: 'ask' leaves the user's own OpenCode permission rules alone; absent = 'yolo' (D10).
    ...attention.opencodeEnv(session.opencodePermissions ?? 'yolo')
  }
  const key = OPENCODE_PLUGIN_ENV_VAR
  if (typeof session.model === 'string' && session.model.length > 0) {
    env[key] = applyConfigPatch(env[key], { model: session.model })
  }
  if (configPatch !== undefined) {
    env[key] = applyConfigPatch(env[key], { ...configPatch })
  }
  return {
    sessionId: session.id,
    cwd: session.cwd,
    claudeArgs: [],
    internalArgs,
    command: 'opencode',
    env,
    cols: INITIAL_COLS,
    rows: INITIAL_ROWS
  }
}

/**
 * Builds the pty launch options for Cursor CLI (D81). `--yolo` is the yolo flag (the CLI's own name; `--force` is only an older alias);
 * `--trust` trusts the workspace without prompting (Jarvis types into the pty, so a trust question would swallow a
 * prompt). A new session starts `cursor-agent --yolo --trust [--model m]`; a known chat id resumes with
 * `--resume <id>`, otherwise a fresh chat starts. The session folder is the pty cwd, so `--workspace` is not used.
 * Throws when neither `cursor-agent` nor `agent` is on PATH, with the install command for this platform.
 * D107: `cursorArgs` (the Office's --approve-mcps and model) go after the model and before `--resume`.
 */
export function buildCursorStartOptions(
  session: Session,
  attention: AttentionService,
  cursorArgs: readonly string[] = []
): StartOptions {
  const command = detectCursorCommand()
  if (command === null) {
    throw new Error(`Cursor CLI not found. ${CURSOR_INSTALL_HINT}`)
  }
  ensureCursorWorkspaceTrusted(session.cwd)
  const internalArgs = [
    '--yolo',
    '--trust',
    ...(typeof session.model === 'string' && session.model.length > 0 ? ['--model', session.model] : []),
    ...cursorArgs,
    ...(typeof session.cursorChatId === 'string' && session.cursorChatId.length > 0
      ? ['--resume', session.cursorChatId]
      : [])
  ]
  return {
    sessionId: session.id,
    cwd: session.cwd,
    claudeArgs: [],
    internalArgs,
    command,
    env: attention.envFor(session.id),
    cols: INITIAL_COLS,
    rows: INITIAL_ROWS
  }
}
