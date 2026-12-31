// Window shell (D31): one per window. Holds what is shared by every mode (store, usage, mode switch, focus requests,
// quota toasts) and mounts the workspace of the mode on screen. The main window also plays sounds and shows the
// "While you were away" summary; the popped-out Code window only shows Code mode.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useAttentionSound } from './sound'
import { useUsage } from './usage/useUsage'
import { QuotaToast } from './usage/QuotaToast'
import { CrashNotice } from './shell/CrashNotice'
import { Toaster } from './shell/Toaster'
import { QuickPromptWheel } from './quickPrompts/QuickPromptWheel'
import { MorningBriefDialog } from './timeline/MorningBriefDialog'
import { TooltipProvider } from './components/ui/tooltip'
import { useSessionStore } from './state/useSessionStore'
import type { Id, RuntimeState, Session } from '../shared/types'
import { useUserActivityReporter } from './shell/useUserActivityReporter'
import { AwayDialog } from './timeline/AwayDialog'
import { useAwaySummary } from './timeline/useAwaySummary'
import { ModeWorkspace } from './mode/ModeWorkspace'
import type { ModeChrome } from './mode/ModeTitleBar'
import { decideFocus, needsYouCounts, sessionMode } from './mode/modeLogic'
import { useUiMode } from './mode/useUiMode'
import type { FocusRequest } from './mode/useWorkspaceNav'
import { JarvisConfirm } from './jarvis/JarvisConfirm'
import { useJarvisShortcut } from './jarvis/useJarvisShortcut'
import { JarvisPanel } from './jarvis/JarvisPanel'
import { openJarvisPanel } from './jarvis/jarvisPanelStore'
import { JarvisSpeaker } from './jarvis/JarvisSpeaker'
import { useJarvisUi } from './jarvis/useJarvisUi'
import { useGraphicsPrefs } from './Terminal/graphicsPrefs'
import { useGpuInfo } from './Terminal/useGpuInfo'
import { resolveReducedEffects } from './Terminal/terminalRenderer'
import { animatedSessionCount, nextFleetBusy } from './Terminal/effectsLoad'
import './styles.css'

/** Plays the user's notification sounds. Mounted in the main window only, so a sound is never played twice. */
function AttentionSoundPlayer(): null {
  useAttentionSound()
  return null
}

/**
 * No-GPU support (D62): reduced effects when the user asked for them or Chromium only renders in software.
 * The flag lives on <html> so one attribute turns off every CSS animation, transition, shadow and blur
 * (styles.css); the terminals turn their cursor blink off through their own hook.
 */
function GraphicsEffects({ runtime }: { readonly runtime: ReadonlyMap<Id, RuntimeState> }): null {
  const prefs = useGraphicsPrefs()
  const { info } = useGpuInfo()
  // Many busy agents pulse many status dots: Auto backs off (D68), with hysteresis so the count hovering near the limit does not flip it.
  const animated = animatedSessionCount(runtime)
  const fleetBusyRef = useRef(false)
  fleetBusyRef.current = nextFleetBusy(fleetBusyRef.current, animated)
  const reduced = resolveReducedEffects(prefs.effects, info?.mode ?? null, fleetBusyRef.current)
  useEffect((): void => {
    document.documentElement.dataset['reduceEffects'] = reduced ? 'true' : 'false'
  }, [reduced])
  return null
}

export function App(): ReactElement {
  useUserActivityReporter()
  const store = useSessionStore()
  const usage = useUsage()
  const ui = useUiMode()
  const away = useAwaySummary()
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)
  // A focus request for a session this window has not received yet (just created in main).
  const [pendingFocus, setPendingFocus] = useState<Id | null>(null)
  const isMain = ui.role === 'main'
  useJarvisShortcut()
  useJarvisUi(ui)

  /** Shows a session from outside the workspace: switches mode first when it belongs to the other one. */
  const requestFocus = useCallback((id: Id): void => {
    const session = store.data?.sessions.find((s: Session): boolean => s.id === id)
    if (session === undefined) {
      setPendingFocus(id)
      return
    }
    setPendingFocus(null)
    // Jarvis (D53) is in no mode: it is shown in its panel.
    if (session.role === 'jarvis') {
      openJarvisPanel()
      return
    }
    const decision = decideFocus(ui.mode, sessionMode(session), ui.codePoppedOut)
    if (decision.switchTo !== undefined) ui.setMode(decision.switchTo)
    setFocusRequest({ id })
  }, [store.data?.sessions, ui.mode, ui.codePoppedOut, ui.setMode])

  // Tray menu and desktop notification clicks (main sends them to the window that should show the session).
  useEffect(() => window.api?.onFocusSession?.(requestFocus), [requestFocus])
  const clearFocus = useCallback((): void => setFocusRequest(null), [])
  useEffect((): void => {
    if (pendingFocus !== null && store.data?.sessions.some((s: Session): boolean => s.id === pendingFocus)) requestFocus(pendingFocus)
  }, [pendingFocus, store.data?.sessions, requestFocus])

  const counts = useMemo(() => needsYouCounts(store.data, store.runtime), [store.data, store.runtime])
  const chrome: ModeChrome = {
    role: ui.role,
    codePoppedOut: ui.codePoppedOut,
    counts,
    windowError: ui.windowError,
    onSwitch: ui.setMode,
    onPopOutCode: ui.popOutCode,
    onDockCode: ui.dockCode
  }

  return (
    <TooltipProvider delayDuration={300}>
      <GraphicsEffects runtime={store.runtime} />
      <ModeWorkspace
        key={ui.mode}
        mode={ui.mode}
        store={store}
        usage={usage}
        chrome={chrome}
        focusRequest={focusRequest}
        onFocusHandled={clearFocus}
        onShowSession={requestFocus}
        onShowAwaySummary={away.showLast}
      />
      {isMain ? <AttentionSoundPlayer /> : null}
      <JarvisPanel data={store.data} runtime={store.runtime} />
      {isMain ? <JarvisConfirm /> : null}
      {isMain ? <JarvisSpeaker /> : null}
      {isMain ? <AwayDialog summary={away.summary} onOpenSession={requestFocus} onClose={away.close} /> : null}
      <QuotaToast />
      {isMain ? <CrashNotice /> : null}
      {isMain ? <MorningBriefDialog onOpenSession={requestFocus} /> : null}
      <QuickPromptWheel data={store.data} runtime={store.runtime} />
      <Toaster />
    </TooltipProvider>
  )
}
