// No-GPU support (D71): the acceleration decision, the GPU classification and the stored preference.
// The state lives here because the entry file decides acceleration before `app.whenReady()` and the
// startup classifies the GPU once the first window exists.
import { app } from 'electron'
import { classifyGpu, parseGpuDevices, type GpuDevice, type GpuInfo } from '../gpuInfo'
import { shouldRestartForSoftware, type GpuModeFile, type GpuModeStore } from '../gpuMode'
import type { GpuPref } from '../../../shared/types'

/** Cap for waiting on Chromium's first GPU report; detection must not delay the renderer's startup for long. */
const GPU_INFO_UPDATE_WAIT_MS = 1200
const GPU_DETECTION_WAIT_MS = 3000

export interface GpuState {
  /** No-GPU support: the GPU process is off for this run (we called app.disableHardwareAcceleration()). */
  accelerationDisabled: boolean
  /** The last classification; 'unknown' until detection finished. */
  info: GpuInfo
  /** The first detection, so IPC.gpuInfo can wait for it instead of answering 'unknown' too early. */
  detection: Promise<GpuInfo> | null
  /** gpu-mode.json: the preference and whether the last run rendered in software. Null when its file is unusable. */
  modeStore: GpuModeStore | null
}

export const gpuState: GpuState = {
  accelerationDisabled: false,
  info: { mode: 'unknown', renderer: '', accelerationDisabled: false, webgl: '' },
  detection: null,
  modeStore: null
}

/** The GPU classification plus the stored preference: what Settings > Terminal shows, and what Jarvis reads (D71). */
export async function readGpuWithPref(): Promise<GpuInfo & { readonly pref: GpuPref }> {
  if (gpuState.detection !== null) gpuState.info = await withTimeout(gpuState.detection, gpuState.info, GPU_DETECTION_WAIT_MS)
  // The stored preference (not the env override): it is what the user's control shows and what the next start uses.
  return { ...gpuState.info, pref: gpuState.modeStore?.load().pref ?? 'auto' }
}

export function saveGpuPref(pref: GpuPref): void {
  if (gpuState.modeStore === null) throw new Error('GPU preference storage is unavailable')
  gpuState.modeStore.save({ pref })
}

/** Resolves with `promise`, or with `fallback` when it takes longer than `ms`: a renderer call must never hang. */
function withTimeout<T>(promise: Promise<T>, fallback: T, ms: number): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}

/**
 * Chromium reports its GPU asynchronously: Electron's own docs say app.getGPUFeatureStatus() is only usable after
 * 'gpu-info-update'. Waiting (bounded) avoids classifying a still-initialising GPU process as software.
 */
function waitForGpuInfoUpdate(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      app.off('gpu-info-update', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    app.on('gpu-info-update', finish)
  })
}

/**
 * First run on a PC without a GPU: this run started with the GPU process on (nothing was known yet), so restart once
 * with it off. `before` is the stored state before the detection was recorded. See shouldRestartForSoftware.
 */
let restartingForGpu = false
export function restartWithoutGpuOnFirstRun(before: GpuModeFile | undefined): void {
  if (restartingForGpu || before === undefined || gpuState.modeStore === null) return
  const decided = process.argv.some((arg) => arg.startsWith('--disable-gpu')) || process.env.SESSIONDECK_GPU_NO_RESTART === '1'
  if (!shouldRestartForSoftware({ file: before, env: process.env.SESSIONDECK_GPU, accelerationDisabled: gpuState.accelerationDisabled, softwareSeen: true, gpuDecidedByLaunch: decided })) return
  restartingForGpu = true
  // Saved first: even if the relaunch is cut short, no second restart can follow.
  gpuState.modeStore.save({ autoRestarted: true, lastSoftware: true })
  app.relaunch()
  app.quit()
}

/**
 * No-GPU support: classify once the first window exists (Chromium has reported its GPU by then) and remember the
 * result, so the next launch can turn acceleration off on a machine that only renders in software. Every step is
 * guarded: a failure leaves 'unknown' and the renderer keeps its default renderer.
 */
async function detectGpu(onError: (where: string, error: unknown) => void): Promise<GpuInfo> {
  let featureStatus: Record<string, string> | null = null
  let devices: readonly GpuDevice[] = []
  await waitForGpuInfoUpdate(GPU_INFO_UPDATE_WAIT_MS)
  try {
    // app.getGPUFeatureStatus() is typed as an interface; the classifier takes the plain status map.
    featureStatus = { ...app.getGPUFeatureStatus() }
  } catch (error) {
    onError('gpu feature status', error)
  }
  try {
    devices = parseGpuDevices(await app.getGPUInfo('basic'))
  } catch (error) {
    onError('gpu info', error)
  }
  const info = classifyGpu({ featureStatus, devices, accelerationDisabled: gpuState.accelerationDisabled })
  gpuState.info = info
  try {
    const before = gpuState.modeStore?.load()
    gpuState.modeStore?.recordDetection(info.mode, gpuState.accelerationDisabled)
    if (info.mode === 'software') restartWithoutGpuOnFirstRun(before)
  } catch (error) {
    onError('gpu mode detection', error)
  }
  return info
}

/** Starts the classification; the result is what IPC.gpuInfo waits for. */
export function startGpuDetection(onError: (where: string, error: unknown) => void): void {
  gpuState.detection = detectGpu(onError).catch((error: unknown) => {
    onError('gpu detection', error)
    return gpuState.info
  })
}

/** The window's own WebGL probe result (true = software); remembered for the next start. */
export function reportGpuProbe(softwareSeen: boolean): void {
  // Only software evidence is stored from the window: 'hardware' from main already covers the other case, and a
  // window that merely failed to probe must not undo a good detection. recordDetection ignores runs where we turned the GPU off.
  if (!softwareSeen) return
  const before = gpuState.modeStore?.load()
  gpuState.modeStore?.recordDetection('software', gpuState.accelerationDisabled)
  restartWithoutGpuOnFirstRun(before)
}
