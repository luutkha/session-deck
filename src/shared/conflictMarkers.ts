// D151 (#9): git conflict markers, parsed and resolved. Shared: the renderer draws the blocks, main writes the result
// (main re-parses the file it reads, so a stale view can never write the wrong lines).
import type { ConflictPick } from './types'

const OURS = '<<<<<<<'
const BASE = '|||||||'
const SPLIT = '======='
const THEIRS = '>>>>>>>'

export interface ConflictBlock {
  readonly index: number
  readonly oursLabel: string
  readonly theirsLabel: string
  readonly ours: readonly string[]
  /** diff3 style only; null when the file has no base section. */
  readonly base: readonly string[] | null
  readonly baseLabel: string
  readonly theirs: readonly string[]
}

export type ConflictSegment =
  | { readonly kind: 'text'; readonly lines: readonly string[] }
  | { readonly kind: 'conflict'; readonly block: ConflictBlock }

export interface ParsedConflicts {
  readonly segments: readonly ConflictSegment[]
  readonly blocks: readonly ConflictBlock[]
  readonly eol: '\n' | '\r\n'
  /** A marker was opened and never closed (or closed out of order): resolve this file in an editor. */
  readonly malformed: boolean
  /** The text ended with a line break. */
  readonly finalEol: boolean
}

function isMarker(line: string, marker: string): boolean {
  return line === marker || line.startsWith(marker + ' ')
}

function label(line: string, marker: string): string {
  return line.slice(marker.length).trim()
}

/** Splits a file into plain text and conflict blocks. */
export function parseConflicts(text: string): ParsedConflicts {
  const eol: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n'
  const finalEol = text.endsWith('\n')
  const body = finalEol ? text.slice(0, text.endsWith('\r\n') ? -2 : -1) : text
  const lines = body.length === 0 ? [] : body.split(/\r?\n/)
  const segments: ConflictSegment[] = []
  const blocks: ConflictBlock[] = []
  let plain: string[] = []
  let malformed = false
  let i = 0
  while (i < lines.length) {
    const line = lines[i] as string
    if (!isMarker(line, OURS)) {
      if (isMarker(line, THEIRS) || line === SPLIT) malformed = malformed || isMarker(line, THEIRS)
      plain.push(line)
      i += 1
      continue
    }
    // A block: <<<<<<< ours [||||||| base] ======= theirs >>>>>>>
    const ours: string[] = []
    let base: string[] | null = null
    const theirs: string[] = []
    let section: 'ours' | 'base' | 'theirs' = 'ours'
    let j = i + 1
    let closed = false
    let theirsLabel = ''
    let baseLabel = ''
    for (; j < lines.length; j += 1) {
      const inner = lines[j] as string
      if (isMarker(inner, OURS)) break
      if (section === 'ours' && isMarker(inner, BASE)) { section = 'base'; base = []; baseLabel = label(inner, BASE); continue }
      if (section !== 'theirs' && inner === SPLIT) { section = 'theirs'; continue }
      if (section === 'theirs' && isMarker(inner, THEIRS)) { closed = true; theirsLabel = label(inner, THEIRS); break }
      if (section === 'ours') ours.push(inner)
      else if (section === 'base') base?.push(inner)
      else theirs.push(inner)
    }
    if (!closed) {
      malformed = true
      plain.push(line)
      i += 1
      continue
    }
    if (plain.length > 0) segments.push({ kind: 'text', lines: plain })
    plain = []
    const block: ConflictBlock = { index: blocks.length, oursLabel: label(line, OURS), theirsLabel, ours, base, baseLabel, theirs }
    blocks.push(block)
    segments.push({ kind: 'conflict', block })
    i = j + 1
  }
  if (plain.length > 0) segments.push({ kind: 'text', lines: plain })
  return { segments, blocks, eol, malformed, finalEol }
}

export function hasConflictMarkers(text: string): boolean {
  const parsed = parseConflicts(text)
  return parsed.blocks.length > 0 || parsed.malformed
}

function pickLines(block: ConflictBlock, pick: ConflictPick): readonly string[] {
  if (pick === 'ours') return block.ours
  if (pick === 'theirs') return block.theirs
  if (pick === 'base') return block.base ?? []
  return [...block.ours, ...block.theirs]
}

function markerLines(block: ConflictBlock): string[] {
  return [
    `${OURS}${block.oursLabel ? ' ' + block.oursLabel : ''}`,
    ...block.ours,
    ...(block.base !== null ? [`${BASE}${block.baseLabel ? ' ' + block.baseLabel : ''}`, ...block.base] : []),
    SPLIT,
    ...block.theirs,
    `${THEIRS}${block.theirsLabel ? ' ' + block.theirsLabel : ''}`
  ]
}

/**
 * The file with each block replaced by its pick; a block with no pick (null/undefined) keeps its markers. Line
 * endings and the final line break are kept. Throws when the picks do not match the blocks or a base pick has no base.
 */
export function resolveConflicts(text: string, picks: readonly (ConflictPick | null)[]): string {
  const parsed = parseConflicts(text)
  if (parsed.malformed) throw new Error('This file has broken conflict markers. Resolve it in your editor.')
  if (picks.length !== parsed.blocks.length) throw new Error('The file changed since it was shown. Reload and try again.')
  const out: string[] = []
  for (const segment of parsed.segments) {
    if (segment.kind === 'text') { out.push(...segment.lines); continue }
    const pick = picks[segment.block.index] ?? null
    if (pick === 'base' && segment.block.base === null) throw new Error('This conflict has no base version.')
    out.push(...(pick === null ? markerLines(segment.block) : pickLines(segment.block, pick)))
  }
  const joined = out.join(parsed.eol)
  return parsed.finalEol && out.length > 0 ? joined + parsed.eol : joined
}
