// Shared contract: the file viewer - what main may read and send to the renderer, and its caps.
// Split out of the old single-file contract; this file is re-exported by ../types.ts, so every caller keeps
// the same import path.


/** D73: what the side-panel file viewer can show for a path a terminal link points at. */
export type FileViewKind = 'markdown' | 'text' | 'image' | 'csv' | 'sheet' | 'docx' | 'pdf'


/** One table of a csv (a single sheet) or an Excel workbook (one per sheet). Cells are display strings. */
export interface FileViewSheet {
  readonly name: string
  readonly rows: readonly (readonly string[])[]
  /** True when rows or columns were cut at FILE_VIEW_MAX_ROWS / FILE_VIEW_MAX_COLS. */
  readonly truncated: boolean
}


/** A file read by main for the viewer. The renderer never touches the disk (same rule as FilePreview). */
export interface FileView {
  /** Absolute path main resolved. */
  readonly path: string
  readonly name: string
  readonly kind: FileViewKind
  readonly size: number
  /** markdown/text: decoded text (capped). docx: HTML from mammoth, UNSANITIZED, the renderer must sanitize it. */
  readonly content: string
  /** image: bytes as base64 (mime tells the type). Empty for other kinds. */
  readonly base64: string
  readonly mime: string
  /** csv: one sheet; sheet (xlsx): every sheet up to FILE_VIEW_MAX_SHEETS. Empty for other kinds. */
  readonly sheets: readonly FileViewSheet[]
  /** True when the file or its text was cut at a size cap. */
  readonly truncated: boolean
  /** D75: a PDF over FILE_VIEW_PDF_MAX_BYTES is NOT sent whole: `base64` is '' and the renderer reads byte ranges with `readFileViewRange` (pdf.js range transport). `size` is the whole file. */
  readonly streamed?: boolean
  /** D74: the file's modified time (ms); with `size` it tells the live reload that the file changed. */
  readonly mtimeMs: number
}


export type FileViewResult =
  | { readonly ok: true; readonly view: FileView }
  | { readonly ok: false; readonly error: string }


/** Caps of the file viewer (main enforces them; main never reads past them). */
export const FILE_VIEW_IMAGE_MAX_BYTES = 10 * 1024 * 1024

export const FILE_VIEW_TEXT_MAX_BYTES = 1024 * 1024

export const FILE_VIEW_DOC_MAX_BYTES = 20 * 1024 * 1024

/** D75: a PDF is sent whole (base64) to the renderer, which draws it with pdf.js; bigger files are refused. */
export const FILE_VIEW_PDF_MAX_BYTES = 30 * 1024 * 1024

/** D75: a bigger PDF is read in ranges (never loaded whole); beyond this it is refused. */
export const FILE_VIEW_PDF_STREAM_MAX_BYTES = 1024 * 1024 * 1024

/** D75: the largest single range main hands out (pdf.js asks for far less per request). */
export const FILE_VIEW_PDF_RANGE_MAX_BYTES = 8 * 1024 * 1024

export const FILE_VIEW_MAX_ROWS = 2000

export const FILE_VIEW_MAX_COLS = 50

export const FILE_VIEW_MAX_SHEETS = 20


/** D74: a cheap look at a viewed file, so the open preview can notice that it changed on disk. */
export type FileViewStat =
  | { readonly ok: true; readonly mtimeMs: number; readonly size: number }
  | { readonly ok: false; readonly error: string; readonly gone?: boolean }


/** D75: one byte range of a big PDF, base64. `start` echoes the request so the renderer can feed pdf.js. */
export type FileViewRangeResult =
  | { readonly ok: true; readonly start: number; readonly base64: string }
  | { readonly ok: false; readonly error: string }


/** D86: result of discarding uncommitted changes of one file or one hunk. Nothing is thrown for a refused request. */
export interface DiscardResult {
  readonly ok: boolean
  /** User-readable reason when ok is false (file changed since the diff was shown, git refused...). */
  readonly error?: string
}
