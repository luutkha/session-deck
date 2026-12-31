// Shared contract: which windows are open and which window a renderer runs in.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.


/** Which windows are open. The Code mode either lives in the main window (switch) or in its own window. */
export interface WindowState {
  readonly codePoppedOut: boolean
}


/** Which window a renderer runs in. 'code' = the popped-out Code window (shows Code mode only). */
export type WindowRole = 'main' | 'code'
