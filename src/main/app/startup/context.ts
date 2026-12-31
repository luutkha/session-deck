// App startup kernel (D31, D86): the shared services of the main process — the store, the windows,
// the pty, the runtime, the attention service and the controller — plus the late-bound lookups that
// resolve a collaborator when it is used instead of when the wiring around it is built.
import { app, type BrowserWindow } from 'electron'
import { tmpdir } from 'node:os'
import type { SessionStore } from '../../store/SessionStore'
import type { DebouncedSaver } from '../../store/persistence'
import type { ActiveSessions } from '../activeSessions'
import type { WindowRegistry } from '../windowRegistry'
import type { ViewerWindowSet } from '../viewerWindows'
import type { ChangesWindowSet } from '../changesWindows'
import type { BoundsStore } from '../changesWindowBounds'
import type { OpenWindowsStore } from '../openChangesWindows'
import type { PtyManager } from '../../pty/PtyManager'
import type { RuntimeRegistry } from '../runtimeRegistry'
import type { UsageRefresher, UsageService } from '../../usage'
import type { SoundRelay } from '../soundRelay'
import type { DesktopNotifier } from '../../notify/desktopNotifier'
import type { WorkerHub } from '../../workers'
import type { QuotaDeliveryDeps } from '../../quota/quotaWiring'
import type { AttentionService } from '../../attention'
import type { SleepScheduler } from '../../sleep/SleepScheduler'
import type { SessionController } from '../sessionController'
import type { KeepCacheScheduler } from '../../keepCache/KeepCacheScheduler'
import type { PromptQueue } from '../../queue/promptQueue'
import type { LastActiveTracker } from '../lastActive'
import type { FeatureWiring } from '../featureWiring'
import type { ConversationSearch } from '../../transcripts/conversationSearch'
import type { LinkService } from '../../links/LinkService'
import type { JarvisWiring } from '../../jarvis/jarvisWiring'
import type { OfficeWiring } from '../../office/officeWiring'
import type { CodeWiring } from '../codeWiring'
import type { LaunchResume } from '../launchResume'
import type { CrashRestore } from '../crashRestore'
import type { PtyRouting } from '../ptyRouting'
import type { DiagnosticsReport } from '../../../shared/types'
import type { NoteLinkStatus } from '../../../shared/prLink'

/** userData when Electron can provide it; the temp dir otherwise, so error logging still has a place to write. */
export function userDataDir(): string {
  try {
    return app.getPath('userData')
  } catch {
    return tmpdir()
  }
}

let mainWindow: BrowserWindow | null = null

/** The main window; it exists only after the startup created it. */
export function currentMainWindow(): BrowserWindow | null {
  return mainWindow
}

/** The startup sets the main window once it is created. */
export function setMainWindow(win: BrowserWindow): void {
  mainWindow = win
}

/**
 * The kernel every startup module builds on. The services are filled in the order the app needs
 * them; the late ones (the controller behind the attention service, Code behind Jarvis and Office)
 * are read through `late`, so a module can be built before the service it talks to exists.
 */
export class StartupContext {
  // --- the store and the windows (store.ts) ---
  store!: SessionStore
  saver!: DebouncedSaver
  activeSessions!: ActiveSessions
  windows!: WindowRegistry<BrowserWindow>
  viewerWindows!: ViewerWindowSet
  changesWindows!: ChangesWindowSet
  changesBounds!: BoundsStore
  openChangesStore!: OpenWindowsStore
  focusSession!: (id: string) => void
  buildDiagnostics!: () => Promise<DiagnosticsReport>
  trackChangesBounds!: (worktreeId: string, win: BrowserWindow) => void
  isMainWindowFocused!: () => boolean
  attachChangesWindow!: (worktreeId: string) => Promise<void>

  // --- the services (services.ts) ---
  pty!: PtyManager
  runtime!: RuntimeRegistry
  usage!: UsageService
  usageRefresher!: UsageRefresher
  relaySound!: SoundRelay
  notifier!: DesktopNotifier
  workers!: WorkerHub
  quotaDelivery!: QuotaDeliveryDeps
  workerSweep!: ReturnType<typeof setInterval>
  sendToWindow!: (channel: string, ...args: unknown[]) => void

  // --- attention and sleep (attention.ts) ---
  attention!: AttentionService
  sleepScheduler!: SleepScheduler
  onScreenSessionIds!: () => ReadonlySet<string>
  isSessionOnScreen!: (id: string) => boolean

  // --- the controller and the features (controller.ts) ---
  controller!: SessionController
  keepCacheScheduler!: KeepCacheScheduler
  promptQueue!: PromptQueue
  lastActive!: LastActiveTracker
  features!: FeatureWiring
  refreshAllUsage!: UsageRefresher
  conversationSearch!: ConversationSearch
  jarvisLinks!: LinkService
  ptyStartedAt!: Map<string, number>
  ptyLastOutputAt!: Map<string, number>

  // --- Jarvis and Office (jarvis.ts) ---
  jarvis!: JarvisWiring
  office!: OfficeWiring
  /** D103: set once Office exists (created after Jarvis, which needs it only when a tool runs). */
  officeRef: OfficeWiring | null = null

  // --- Code mode, the quota guard and the resume (code.ts) ---
  code!: CodeWiring
  launchResume!: LaunchResume
  /** D151 (#22): the run marker and the crash notice (code.ts). */
  crashRestore!: CrashRestore
  /** D151 Wave 5 (M6): which window shows which session's terminal (services.ts). */
  ptyRouting!: PtyRouting

  // --- the main window and the Notes readers (mainWindow.ts) ---
  win!: BrowserWindow
  showChangesWindow!: (worktreeId: string) => void
  folderBranch!: (cwd: string) => Promise<string | null>
  linkStatus!: (urls: readonly string[], cwd: string) => Promise<NoteLinkStatus[]>

  // --- the paths and the options the entry file resolved ---
  userData!: string
  storePath!: string
  attentionSettingsDir!: string
  onError!: (where: string, error: unknown) => void
  appIconPath!: string | null
  trayIconPath!: string | null
  trayAttentionIconPath!: string | null
  preloadPath!: string

  /**
   * The late-bound collaborators: resolved when the callback runs, not when the wiring is built.
   * The attention service is wired before the controller exists; Jarvis and Office before Code.
   */
  readonly late = {
    runtime: (): RuntimeRegistry => this.runtime,
    controller: (): SessionController => this.controller,
    features: (): FeatureWiring => this.features,
    code: (): CodeWiring => this.code,
    jarvis: (): JarvisWiring => this.jarvis,
    /** D103: the Office wiring; null until it exists. */
    officeRef: (): OfficeWiring | null => this.officeRef,
    /** The Office wiring; it exists before any session can start. */
    office: (): OfficeWiring => this.office
  }
}
