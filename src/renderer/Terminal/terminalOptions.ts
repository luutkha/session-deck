import type { ITerminalOptions, ITheme, IWindowsPty } from '@xterm/xterm'
import {
  BASE_FONT_SIZE,
  DEFAULT_FONT_WEIGHT,
  DEFAULT_LINE_HEIGHT,
  effectiveScrollback,
  fontSizeFor,
  fontWeightsFor,
  type TermView
} from './termView'
import { DEFAULT_THEME, type Theme } from '../theme/themePref'

/**
 * D155: a monospace font that exists on every desktop OS before Courier New: Cascadia (Windows 11), Menlo (every
 * Mac), DejaVu Sans Mono / Liberation Mono (most Linux), Consolas (Windows 10). Mac and Linux used to get Courier.
 */
const FONT_FAMILY =
  "'Cascadia Code', 'Cascadia Mono', Menlo, 'DejaVu Sans Mono', 'Liberation Mono', Consolas, 'Courier New', monospace"
const SCROLLBACK_LINES = 10_000
const SMOOTH_SCROLL_OFF = 0
/** D155: the dark surface of the app (`--background`), so the terminal is not a black hole between the panels. */
export const DARK_TERMINAL_BACKGROUND = '#0a0a0a'
/** ConPTY with this Windows build or newer keeps xterm's reflow on (xterm's own rule, see IWindowsPty). */
const CONPTY_REFLOW_BUILD = 21376

/** VS Code Dark+ terminal palette. */
export const TERMINAL_THEME: ITheme = {
  background: DARK_TERMINAL_BACKGROUND,
  foreground: '#cccccc',
  cursor: '#cccccc',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#264f78',
  // D155 (xterm 6 draws its own scrollbar): the thumb colours of the old CSS one, muted text #b0b0b0 at 28/48/60%.
  scrollbarSliderBackground: 'rgba(176, 176, 176, 0.28)',
  scrollbarSliderHoverBackground: 'rgba(176, 176, 176, 0.48)',
  scrollbarSliderActiveBackground: 'rgba(176, 176, 176, 0.6)',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5'
}

/** VS Code Light+-style terminal palette (D89): dark ANSI inks readable on a white background. */
export const LIGHT_TERMINAL_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#1e1e1e',
  cursor: '#1e1e1e',
  cursorAccent: '#ffffff',
  selectionBackground: '#b4d5fe',
  // D155: the light theme's muted text #666666 at the same strengths.
  scrollbarSliderBackground: 'rgba(102, 102, 102, 0.28)',
  scrollbarSliderHoverBackground: 'rgba(102, 102, 102, 0.48)',
  scrollbarSliderActiveBackground: 'rgba(102, 102, 102, 0.6)',
  black: '#1e1e1e',
  red: '#cd3131',
  green: '#137800',
  yellow: '#8a6d00',
  blue: '#0451a5',
  magenta: '#a315a3',
  cyan: '#0e7490',
  white: '#595959',
  brightBlack: '#666666',
  brightRed: '#c00000',
  brightGreen: '#008000',
  brightYellow: '#8a6d00',
  brightBlue: '#0451a5',
  brightMagenta: '#a315a3',
  brightCyan: '#0e7490',
  brightWhite: '#262626'
}

/** The palette a pane is built with; the dark object is unchanged (D89). */
export function terminalThemeFor(theme: Theme): ITheme {
  return theme === 'light' ? LIGHT_TERMINAL_THEME : TERMINAL_THEME
}

/**
 * D155: tells xterm the pty is ConPTY so it handles ConPTY's resize behaviour (rows added on grow come from the
 * scrollback). Only with a known build at or past 21376: an older or unknown build would make xterm turn reflow OFF,
 * which is worse than saying nothing. Off Windows: undefined.
 */
export function windowsPtyFor(platform: string | undefined, osVersion: string | undefined): IWindowsPty | undefined {
  if (platform !== 'win32' || osVersion === undefined) return undefined
  const build = Number(osVersion.split('.')[2])
  if (!Number.isInteger(build) || build < CONPTY_REFLOW_BUILD) return undefined
  return { backend: 'conpty', buildNumber: build }
}

const DEFAULT_WEIGHTS = fontWeightsFor(DEFAULT_FONT_WEIGHT)

/**
 * Options every terminal pane is constructed with. `convertEol` stays off: ConPTY already emits CRLF and handles
 * win32 quirks (xterm 6 removed `windowsMode`; `windowsPty` below is the replacement). `smoothScrollDuration` is 0
 * so burst output never lags behind.
 * D155: `rescaleOverlappingGlyphs` shrinks a symbol wider than its cell (Claude's ⏺ ✻ ⎿) instead of letting it
 * cover the next character; a pane you are not typing in hides its cursor (`cursorInactiveStyle: 'none'`), so no
 * hollow box sits on Claude's placeholder text.
 */
export const TERMINAL_OPTIONS: ITerminalOptions = {
  fontFamily: FONT_FAMILY,
  fontSize: BASE_FONT_SIZE,
  fontWeight: DEFAULT_WEIGHTS.normal,
  fontWeightBold: DEFAULT_WEIGHTS.bold,
  lineHeight: DEFAULT_LINE_HEIGHT,
  cursorBlink: true,
  cursorStyle: 'block',
  cursorInactiveStyle: 'none',
  rescaleOverlappingGlyphs: true,
  scrollback: SCROLLBACK_LINES,
  allowProposedApi: true,
  convertEol: false,
  smoothScrollDuration: SMOOTH_SCROLL_OFF,
  theme: TERMINAL_THEME
}

/**
 * D155: the mouse-wheel speed xterm 5 had. xterm 6 scrolls through VS Code's scrollable element, which turns one
 * wheel notch (`wheelDeltaY` 120) into 50px; xterm 5 scrolled by the event's `deltaY`, which Chromium on Windows and
 * Linux reports as 100px per notch (wheelDeltaY = 1.2 x deltaY, touchpads included). 2 makes it 1:1 again, so scrolling
 * back through a long Claude answer is not half as fast after the upgrade. macOS keeps xterm's default: its Chrome
 * reports wheelDeltaY on another scale, and it was not measured.
 */
export function scrollSensitivityFor(platform: string | undefined): number {
  return platform === 'darwin' ? 1 : 2
}

/** Whether reduced effects are on and whether the profile came from a saved user value. */
export interface ScrollbackContext {
  readonly reducedEffects: boolean
  readonly explicit: boolean
}

/**
 * The options a NEW pane is constructed with for a terminal profile (zoom + scrollback, D-Bar):
 * the base options with the profile's font size and scrollback. Live zoom changes fontSize on
 * mounted panes (paneFactory.applyTerminalFontSize); scrollback is a construction option, so
 * reduced effects can only lower it here (W4-H). Without a context the profile is used as-is.
 */
export function terminalOptionsFor(
  view: TermView,
  scrollback?: ScrollbackContext,
  theme: Theme = DEFAULT_THEME,
  windowsPty?: IWindowsPty
): ITerminalOptions {
  const weights = fontWeightsFor(view.fontWeight)
  return {
    ...TERMINAL_OPTIONS,
    fontSize: fontSizeFor(view.zoomPercent),
    lineHeight: view.lineHeight,
    fontWeight: weights.normal,
    fontWeightBold: weights.bold,
    ...(windowsPty === undefined ? {} : { windowsPty }),
    theme: terminalThemeFor(theme),
    scrollback: scrollback === undefined
      ? view.scrollbackLines
      : effectiveScrollback({ reducedEffects: scrollback.reducedEffects, view, explicit: scrollback.explicit })
  }
}
