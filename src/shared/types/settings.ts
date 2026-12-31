// Shared contract: the app settings, their defaults and how a stored (partial) set is resolved.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.

import type { Id, AgentKind } from './base'
import type { JarvisSettings } from './jarvis'
import type { McpSettings } from './mcp'
import { MCP_DEFAULT_PORT } from '../externalMcp'


/** Moves a session between statuses by itself when Claude's activity changes. null = leave the status alone. */
export interface AutoStatusSettings {
  readonly enabled: boolean
  readonly working: Id | null
  readonly needsInput: Id | null
  readonly finished: Id | null
}


/** Puts idle sessions to sleep (stops their Claude process, keeps the card and the conversation). */
export interface SleepSettings {
  readonly enabled: boolean
  /** Minutes without input, output or activity before a session may sleep (1 to 1440). */
  readonly afterMinutes: number
  /**
   * Sleep ALL sessions (the one on screen too) once the whole app is idle: no session working or waiting for the user,
   * no session output, and no keyboard/mouse input in SessionDeck for `allAfterMinutes`. Keep-awake and Remote Control
   * sessions are spared. Independent of `enabled`.
   */
  readonly allEnabled: boolean
  /** Minutes the whole app must be idle before everything sleeps (1 to 1440). */
  readonly allAfterMinutes: number
}


/** Hub board behaviour. */
export interface HubSettings {
  /** Opening the Hub scrolls the board to the status column with the most sessions. */
  readonly scrollToBusiest: boolean
}


/** App launch behaviour (D50). */
export interface LaunchSettings {
  /** Sessions that were running when SessionDeck quit are resumed in the background on the next launch. */
  readonly resumeRunning: boolean
}


/** Which agent new sessions use by default, and the default OpenCode model (empty = OpenCode's own default). */
export interface AgentSettings {
  readonly defaultAgent: AgentKind
  readonly opencodeModel: string
}


export interface TraySettings {
  /** Closing the window hides it to the tray (sessions keep running) instead of quitting. */
  readonly closeToTray: boolean
  /** Windows desktop notifications when a session needs attention / a quota alert fires. */
  readonly desktopNotifications: boolean
  /** Skip desktop notifications while the SessionDeck window is focused. */
  readonly notifyOnlyWhenUnfocused: boolean
  /** D151 (#31): a desktop notice when a session asks for permission or a question (default on). */
  readonly notifyPermission: boolean
  /** D151 (#31): ... when a turn finished (default on). */
  readonly notifyDone: boolean
  /** D151 (#31): ... when a session sits idle waiting for input (default off). */
  readonly notifyIdle: boolean
  /** D151 (#31): ... when a session rings the terminal bell (default off). */
  readonly notifyBell: boolean
  /** D151 (#31): quiet hours, off by default ("Off, I set them"); "HH:MM" local, may cross midnight. */
  readonly quietHoursEnabled: boolean
  readonly quietStart: string
  readonly quietEnd: string
  /** D151 (#31): quiet hours also silence the attention sounds (default on). */
  readonly quietSilencesSounds: boolean
}


export interface QuotaSettings {
  readonly enabled: boolean
  readonly warnAtPercent: number // 1..99, e.g. 80
  readonly criticalAtPercent: number // 2..100, greater than warnAtPercent, e.g. 95
  readonly notifyOnReset: boolean
  /** What to do when the 5-hour window reaches criticalAtPercent (D30). */
  readonly criticalAction: QuotaCriticalAction
  /** What to do when the 5-hour window resets while sessions wait (slept for quota or stopped at the limit). */
  readonly resetAction: QuotaResetAction
  /** On wake after a reset, type "continue" into sessions whose turn was cut off by the usage limit. */
  readonly continueOnWake: boolean
  /** Show the OpenCode Go usage bars (the plugin asks zen/go/v1/usage; the key never reaches the app). */
  readonly showOpencodeGo: boolean
  /**
   * Show the quota bars of Codex, Cursor, Kimi and Grok (D96). They are read from each agent's own login while a
   * session of that agent is open. Optional so older saved settings and test literals stay valid; absent = on.
   */
  readonly showAgentUsage?: boolean
}


/** ask = the critical toast offers "Sleep idle sessions"; sleep = do it automatically; nothing = only warn. */
export type QuotaCriticalAction = 'ask' | 'sleep' | 'nothing'

/** ask = the reset toast offers "Wake N sessions"; wake = wake them automatically. */
export type QuotaResetAction = 'ask' | 'wake'


/** "While you were away" summary (D29). */
export interface AwaySettings {
  readonly enabled: boolean
  /** Minutes without key/click/wheel in SessionDeck before the user counts as away (MIN_SLEEP_MINUTES..MAX_SLEEP_MINUTES). */
  readonly afterMinutes: number
}


/**
 * Repeats the alert (sound, taskbar flash, desktop notice) while a session stays needs-you and unread (D44).
 * The session on screen never reminds, and the user's own "unread" flag is silent by rule.
 */
export interface ReminderSettings {
  readonly enabled: boolean
  /** Minutes a needs-you session stays unread before the alert repeats (1..120). */
  readonly afterMinutes: number
}


/** Code mode (D31). */
export interface CodeSettings {
  /** Folder new worktrees go in (<root>/<repo name>/<worktree folder>). '' = <home>/SessionDeck/worktrees. Absolute when set. */
  readonly worktreesRoot: string
  /** Program used by Shell sessions. */
  readonly shell: ShellKind
  /**
   * Opt-in (default off): answer Claude's "Do you trust the files in this folder?" prompt in a freshly created
   * worktree by typing the same Down + Enter a user would. Only the first start of a Claude Code session; never a
   * resumed one, and never an Ops session.
   */
  readonly autoTrustWorktrees: boolean
}


/** D151: 'system' = this computer's usual shell (PowerShell on Windows, the login shell on macOS/Linux). */
export type ShellKind = 'system' | 'powershell' | 'pwsh' | 'cmd' | 'zsh' | 'bash' | 'fish'


export interface AppSettings {
  readonly autoStatus: AutoStatusSettings
  readonly tray: TraySettings
  readonly quota: QuotaSettings
  readonly sleep: SleepSettings
  readonly agents: AgentSettings
  readonly hub: HubSettings
  readonly launch: LaunchSettings
  readonly away: AwaySettings
  readonly reminder: ReminderSettings
  readonly code: CodeSettings
  readonly jarvis: JarvisSettings
  readonly mcp: McpSettings
}


export interface SettingsPatch {
  readonly autoStatus?: Partial<AutoStatusSettings>
  readonly tray?: Partial<TraySettings>
  readonly quota?: Partial<QuotaSettings>
  readonly sleep?: Partial<SleepSettings>
  readonly agents?: Partial<AgentSettings>
  readonly hub?: Partial<HubSettings>
  readonly launch?: Partial<LaunchSettings>
  readonly away?: Partial<AwaySettings>
  readonly reminder?: Partial<ReminderSettings>
  readonly code?: Partial<CodeSettings>
  readonly jarvis?: Partial<JarvisSettings>
  readonly mcp?: Partial<McpSettings>
}


export const DEFAULT_APP_SETTINGS: AppSettings = {
  autoStatus: { enabled: true, working: 'working', needsInput: 'waiting', finished: 'review' },
  tray: {
    closeToTray: true, desktopNotifications: true, notifyOnlyWhenUnfocused: true,
    notifyPermission: true, notifyDone: true, notifyIdle: false, notifyBell: false,
    quietHoursEnabled: false, quietStart: '22:00', quietEnd: '07:00', quietSilencesSounds: true
  },
  // Hands-off defaults (D33): sleep idle sessions at the critical level, wake + continue after the reset, no asking.
  quota: { enabled: true, warnAtPercent: 80, criticalAtPercent: 95, notifyOnReset: true, criticalAction: 'sleep', resetAction: 'wake', continueOnWake: true, showOpencodeGo: true, showAgentUsage: true },
  sleep: { enabled: false, afterMinutes: 30, allEnabled: false, allAfterMinutes: 60 },
  agents: { defaultAgent: 'claude', opencodeModel: '' },
  hub: { scrollToBusiest: true },
  launch: { resumeRunning: true },
  away: { enabled: true, afterMinutes: 15 },
  reminder: { enabled: true, afterMinutes: 10 },
  code: { worktreesRoot: '', shell: 'system', autoTrustWorktrees: false },
  // D53: "use sonnet first, changeable".
  jarvis: {
    model: 'sonnet',
    agent: 'claude',
    opencodeModel: '',
    cursorModel: '',
    watchEnabled: false,
    watchEveryMinutes: 10,
    plansEnabled: false,
    bulkConfirmOver: 1
  },
  // D147: always on while the app runs; full Jarvis permission until Settings > MCP restricts it.
  mcp: { port: MCP_DEFAULT_PORT, allowAll: true, allowedTools: [] }
}


export const MIN_SLEEP_MINUTES = 1

export const MAX_SLEEP_MINUTES = 1440


export const MIN_REMINDER_MINUTES = 1

export const MAX_REMINDER_MINUTES = 120


/** Fills every missing field with its default (a stored value that is present always wins). */
export function resolveSettings(stored: Partial<{ [K in keyof AppSettings]: Partial<AppSettings[K]> }> | undefined): AppSettings {
  return {
    autoStatus: { ...DEFAULT_APP_SETTINGS.autoStatus, ...(stored?.autoStatus ?? {}) },
    tray: { ...DEFAULT_APP_SETTINGS.tray, ...(stored?.tray ?? {}) },
    quota: { ...DEFAULT_APP_SETTINGS.quota, ...(stored?.quota ?? {}) },
    sleep: { ...DEFAULT_APP_SETTINGS.sleep, ...(stored?.sleep ?? {}) },
    agents: { ...DEFAULT_APP_SETTINGS.agents, ...(stored?.agents ?? {}) },
    hub: { ...DEFAULT_APP_SETTINGS.hub, ...(stored?.hub ?? {}) },
    launch: { ...DEFAULT_APP_SETTINGS.launch, ...(stored?.launch ?? {}) },
    away: { ...DEFAULT_APP_SETTINGS.away, ...(stored?.away ?? {}) },
    reminder: { ...DEFAULT_APP_SETTINGS.reminder, ...(stored?.reminder ?? {}) },
    code: { ...DEFAULT_APP_SETTINGS.code, ...(stored?.code ?? {}) },
    jarvis: { ...DEFAULT_APP_SETTINGS.jarvis, ...(stored?.jarvis ?? {}) },
    mcp: { ...DEFAULT_APP_SETTINGS.mcp, ...(stored?.mcp ?? {}) }
  }
}
