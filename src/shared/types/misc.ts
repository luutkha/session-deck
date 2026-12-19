// Shared contract: the small leftovers - links, the login item, the GPU info and the diagnostics report.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.


export interface LoginItemState {
  readonly supported: boolean // false when running unpackaged (dev)
  readonly openAtLogin: boolean
}



/** How Chromium renders here: a real GPU, software (SwiftShader / Basic Render Driver), or not detected yet. */
export type GpuMode = 'hardware' | 'software' | 'unknown'


/** What main measured about this run's GPU; the renderer picks xterm's renderer and a reduced-effects mode from it. */
export interface GpuInfo {
  readonly mode: GpuMode
  /** Human text: the adapter's deviceString (e.g. "NVIDIA ..."), or "SwiftShader (software)". */
  readonly renderer: string
  /** Hardware acceleration is off for this run (we or the user disabled it). */
  readonly accelerationDisabled: boolean
  /** Raw `webgl` entry of app.getGPUFeatureStatus(); '' when unknown. */
  readonly webgl: string
}


/** GPU acceleration preference, applied at the next start. Env SESSIONDECK_GPU=on|off overrides it for one run. */
export type GpuPref = 'auto' | 'on' | 'off'


/** What a piece of terminal text points at. 'file' and 'folder' are absolute paths that existed when resolved. */
export type LinkKind = 'url' | 'file' | 'folder'


export interface ResolvedLink {
  readonly kind: LinkKind
  /** http(s)/mailto URL, or an absolute Windows path. */
  readonly target: string
  /** 1-based position parsed from "path:12:5" style suffixes; informational (files open in the default app). */
  readonly line?: number
  readonly column?: number
}


export interface OpenLinkResult {
  readonly ok: boolean
  readonly kind?: LinkKind
  /** D58: the file was shown selected in its folder instead of opened (asked for, or a program/script). */
  readonly revealed?: boolean
  /** User-readable reason when ok is false. */
  readonly error?: string
}


/** D74: what the app knows about the installed OpenCode (Settings > Agents). */
export interface OpencodeInfo {
  /** First version-looking token of `opencode --version`, or null when it could not be read. */
  readonly version: string | null
  /** Whether `opencode --help` lists `--standalone` (D72). */
  readonly supportsStandalone: boolean
  /** When this answer was probed (ms since the epoch); 0 = no probe finished yet. */
  readonly checkedAt: number
  /** True while a probe is running. */
  readonly probing: boolean
}


/** D86: one probed command line tool of the diagnostics report. */
export interface DiagnosticTool {
  readonly name: string
  readonly found: boolean
  readonly path?: string
  /** First line of `<tool> --version`; absent when not found or the probe failed. */
  readonly version?: string
}


/** D86: a folder the app depends on and whether it exists. */
export interface DiagnosticDir {
  readonly name: string
  readonly path: string
  readonly exists: boolean
}


/** D86: the self-diagnostics report (Settings > Diagnostics). Never contains secrets, prompts or file contents. */
export interface DiagnosticsReport {
  readonly generatedAt: number
  readonly app: {
    readonly version: string
    readonly electron: string
    readonly chrome: string
    readonly node: string
    readonly platform: string
    readonly arch: string
  }
  readonly tools: readonly DiagnosticTool[]
  readonly dirs: readonly DiagnosticDir[]
  /** Last lines of the main-process error log, newest last; [] when there is none. */
  readonly logTail: readonly string[]
}
