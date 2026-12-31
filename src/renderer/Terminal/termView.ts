// Pure terminal view preferences (zoom + scrollback), renderer-only like the split layout.
// No React, no DOM, no IPC: localStorage access goes through guarded helpers like shellPrefs.
import { readStorageItem, writeStorageItem } from '../shell/shellPrefs'
import { isRecord } from '../../shared/guards'

/** D155: the text weight of every pane. Light suits the GPU renderer's grey-scale anti-aliasing (no ClearType). */
export type TermFontWeight = 'light' | 'regular'

export interface TermView {
  /** 50..200; 100 = the base font size. */
  readonly zoomPercent: number
  /** 1000..100000 lines of scrollback per pane. */
  readonly scrollbackLines: number
  /** D155: 1.0..1.5, the row height as a multiple of the font's (live). */
  readonly lineHeight: number
  /** D155: live. */
  readonly fontWeight: TermFontWeight
}

export const TERM_VIEW_STORAGE_KEY = 'sessiondeck.termview.v1'
/** D155: 13 px like the app's UI text (was 14, which looked heavy next to the 13 px sidebar). */
export const BASE_FONT_SIZE = 13
export const MIN_FONT_SIZE = 7
export const MAX_FONT_SIZE = 32
export const ZOOM_MIN = 50
export const ZOOM_MAX = 200
export const ZOOM_STEP = 10
export const SCROLLBACK_MIN = 1_000
export const SCROLLBACK_MAX = 100_000
export const LINE_HEIGHT_MIN = 1.0
export const LINE_HEIGHT_MAX = 1.5
export const LINE_HEIGHT_STEP = 0.05
export const DEFAULT_LINE_HEIGHT = 1.1
export const DEFAULT_FONT_WEIGHT: TermFontWeight = 'regular'
export const DEFAULT_TERM_VIEW: TermView = {
  zoomPercent: 100,
  scrollbackLines: 10_000,
  lineHeight: DEFAULT_LINE_HEIGHT,
  fontWeight: DEFAULT_FONT_WEIGHT
}

/** The xterm `fontWeight` / `fontWeightBold` pair for a weight choice. */
export function fontWeightsFor(weight: TermFontWeight): { readonly normal: number; readonly bold: number } {
  return weight === 'light' ? { normal: 300, bold: 600 } : { normal: 400, bold: 700 }
}

/** Clamped to 1.0..1.5 and rounded to 2 decimals (steps of 0.05 stay exact). */
export function clampLineHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LINE_HEIGHT
  return Math.round(Math.min(LINE_HEIGHT_MAX, Math.max(LINE_HEIGHT_MIN, value)) * 100) / 100
}

function fontWeightOf(value: unknown): TermFontWeight {
  return value === 'light' || value === 'regular' ? value : DEFAULT_FONT_WEIGHT
}
/** W4-H: scrollback for NEW panes on a software GPU (no saved terminal profile). */
export const REDUCED_SCROLLBACK_LINES = 2_000

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function clampZoom(percent: number): number {
  return clampInt(percent, ZOOM_MIN, ZOOM_MAX)
}

export function clampScrollback(lines: number): number {
  return clampInt(lines, SCROLLBACK_MIN, SCROLLBACK_MAX)
}

/** One shortcut/wheel step from the current zoom, clamped. */
export function nextZoom(current: number, delta: number): number {
  return clampZoom(clampZoom(current) + delta)
}

/** The xterm font size for a zoom percentage (7..32 px keeps rendering sane). */
export function fontSizeFor(zoomPercent: number): number {
  const scaled = Math.round((BASE_FONT_SIZE * clampZoom(zoomPercent)) / 100)
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, scaled))
}

export function normalizeTermView(view: TermView): TermView {
  return {
    zoomPercent: clampZoom(view.zoomPercent),
    scrollbackLines: clampScrollback(view.scrollbackLines),
    lineHeight: clampLineHeight(view.lineHeight),
    fontWeight: fontWeightOf(view.fontWeight)
  }
}

/** Parses a stored record; malformed JSON or wrong shapes → null (caller falls back to defaults). */
export function parseTermView(raw: string | null): TermView | null {
  if (raw === null || raw.trim().length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const zoomPercent = parsed['zoomPercent']
  const scrollbackLines = parsed['scrollbackLines']
  if (typeof zoomPercent !== 'number' || typeof scrollbackLines !== 'number') return null
  // D155: profiles saved before line height / weight existed keep working with the defaults.
  const lineHeight = parsed['lineHeight']
  return normalizeTermView({
    zoomPercent,
    scrollbackLines,
    lineHeight: typeof lineHeight === 'number' ? lineHeight : DEFAULT_LINE_HEIGHT,
    fontWeight: fontWeightOf(parsed['fontWeight'])
  })
}

export function serializeTermView(view: TermView): string {
  return JSON.stringify(normalizeTermView(view))
}

/** The app-wide terminal profile (both windows read the same key). Missing/garbage → defaults. */
export function readTermView(): TermView {
  return parseTermView(readStorageItem(TERM_VIEW_STORAGE_KEY)) ?? DEFAULT_TERM_VIEW
}

/** True only for a valid saved profile; a missing or garbage key means "no user choice". */
export function hasStoredTermView(): boolean {
  return parseTermView(readStorageItem(TERM_VIEW_STORAGE_KEY)) !== null
}

/**
 * Scrollback a NEW pane is constructed with. On a software GPU every buffer row is painted on
 * the CPU, so without a saved profile the default shrinks; a user-chosen value always wins.
 * Existing panes are untouched: xterm applies scrollback only at construction time.
 */
export function effectiveScrollback(input: {
  readonly reducedEffects: boolean
  readonly view: TermView
  readonly explicit: boolean
}): number {
  if (input.reducedEffects && !input.explicit) {
    return Math.min(input.view.scrollbackLines, REDUCED_SCROLLBACK_LINES)
  }
  return input.view.scrollbackLines
}

export function storeTermView(view: TermView): void {
  writeStorageItem(TERM_VIEW_STORAGE_KEY, serializeTermView(view))
}
