// D142: search across every Settings section. The sections are hand-written rows, so the filter works on what is
// rendered: each row (a direct child block of a section) stays when its text holds every word of the query; a
// section whose name or keywords match, but none of whose rows do, shows whole. Nothing to keep in sync when a
// setting is added.

/** Extra words a section answers to besides its name (things people search for that its rows do not say). */
export const SECTION_KEYWORDS: Readonly<Record<string, string>> = {
  general: 'theme dark light tray startup login notifications',
  agents: 'claude opencode cursor jarvis model engine',
  mcp: 'external agent outside endpoint token port allow actions tools',
  code: 'git worktree repository branch',
  terminal: 'font graphics renderer zoom scrollback',
  shortcuts: 'hotkeys keyboard keys bindings combo',
  quickPrompts: 'wheel ping hold g prompt snippet template',
  sound: 'audio volume reminder bell',
  automation: 'auto status sleep idle',
  quota: 'usage limit plan reset autopilot',
  statuses: 'columns hub colors',
  diagnostics: 'logs debug version check troubleshoot'
}

export function queryWords(query: string): readonly string[] {
  return query.toLowerCase().split(/\s+/).filter((word) => word.length > 0)
}

export function textMatches(text: string, words: readonly string[]): boolean {
  if (words.length === 0) return true
  const haystack = text.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

export function sectionMatches(id: string, label: string, words: readonly string[]): boolean {
  return words.length > 0 && textMatches(`${label} ${SECTION_KEYWORDS[id] ?? ''}`, words)
}

function isSeparator(element: Element): boolean {
  return element.getAttribute('data-slot') === 'separator' || element.getAttribute('role') === 'separator'
}

/** The row blocks of one rendered section: the children of each section root (one level down). */
export function settingRows(wrapper: Element): readonly Element[] {
  const rows: Element[] = []
  for (const root of Array.from(wrapper.children)) {
    if (isSeparator(root)) continue
    const children = Array.from(root.children).filter((child) => !isSeparator(child))
    if (children.length > 1) rows.push(...children)
    else rows.push(root)
  }
  return rows
}

/** Which rows to show: the matching ones, or all of them when none match but the section itself does. */
export function rowsToShow(rowMatches: readonly boolean[], sectionMatched: boolean): readonly boolean[] {
  return rowMatches.some(Boolean) ? rowMatches : rowMatches.map(() => sectionMatched)
}

/** Hides the rows of one section that are not shown (see rowsToShow) and every separator. Returns the shown count. */
export function applyRowFilter(wrapper: Element, words: readonly string[], sectionMatched: boolean): number {
  for (const separator of Array.from(wrapper.querySelectorAll('[data-slot="separator"]'))) {
    separator.toggleAttribute('hidden', true)
  }
  const rows = settingRows(wrapper)
  const show = rowsToShow(rows.map((row) => textMatches(row.textContent ?? '', words)), sectionMatched)
  rows.forEach((row, index) => row.toggleAttribute('hidden', show[index] !== true))
  return show.filter(Boolean).length
}
