// D105: release notes built from the completion reports. Pure: the caller picks the tasks, this file only formats them.
// A report is markdown written by the Tech Lead, so the notes reuse its Summary and What changed sections.
export interface ReleaseNoteTask {
  readonly id: string
  readonly title: string
  readonly repoName?: string
  readonly doneAt: number
  /** markdown */
  readonly report: string
}

/** One task's text (summary plus changes) is capped so one huge report cannot bury the rest of the notes. */
export const RELEASE_NOTE_TEXT_MAX = 3000

const HEADING_RE = /^(#{1,6})\s+(.*)$/

interface Heading {
  readonly level: number
  readonly text: string
}

function headingOf(line: string): Heading | undefined {
  const match = HEADING_RE.exec(line)
  if (match === null) return undefined
  const text = match[2].replace(/\s+#+\s*$/, '').trim()
  return text.length > 0 ? { level: match[1].length, text } : undefined
}

/**
 * The body of the first `#`..`######` heading whose text matches one of the names (case-insensitive), up to the next
 * heading of the same or a higher level. Undefined when no such heading exists or its body is empty.
 */
export function extractSection(markdown: string, names: readonly string[]): string | undefined {
  const wanted = names.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0)
  if (wanted.length === 0) return undefined
  const lines = markdown.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const heading = headingOf(lines[index])
    if (heading === undefined || !wanted.includes(heading.text.toLowerCase())) continue
    const body: string[] = []
    for (let next = index + 1; next < lines.length; next += 1) {
      const following = headingOf(lines[next])
      if (following !== undefined && following.level <= heading.level) break
      body.push(lines[next])
    }
    const text = body.join('\n').trim()
    return text.length > 0 ? text : undefined
  }
  return undefined
}

/** The report's first paragraph outside a heading: used when the report has no Summary section. */
function firstParagraph(markdown: string): string | undefined {
  const paragraph: string[] = []
  for (const line of markdown.split(/\r?\n/)) {
    if (headingOf(line) !== undefined) {
      if (paragraph.length > 0) break
      continue
    }
    if (line.trim().length === 0) {
      if (paragraph.length > 0) break
      continue
    }
    paragraph.push(line.trim())
  }
  return paragraph.length > 0 ? paragraph.join(' ') : undefined
}

function taskBody(task: ReleaseNoteTask): string {
  const summary = extractSection(task.report, ['Summary']) ?? firstParagraph(task.report)
  const changed = extractSection(task.report, ['What changed', 'Changes'])
  const parts: string[] = []
  if (summary !== undefined) parts.push(summary)
  if (changed !== undefined) parts.push(`#### What changed\n\n${changed}`)
  const text = parts.join('\n\n')
  return text.length > RELEASE_NOTE_TEXT_MAX ? text.slice(0, RELEASE_NOTE_TEXT_MAX).trimEnd() : text
}

function formatLocalDate(at: number): string {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** Plain comparison, so the order does not depend on the machine's locale. */
function compareText(left: string, right: string): number {
  const a = left.toLowerCase()
  const b = right.toLowerCase()
  if (a < b) return -1
  if (a > b) return 1
  if (left < right) return -1
  return left > right ? 1 : 0
}

function pushTasks(lines: string[], tasks: readonly ReleaseNoteTask[]): void {
  const newestFirst = [...tasks].sort((left, right) => right.doneAt - left.doneAt)
  for (const task of newestFirst) {
    lines.push(`### ${task.title.trim()}`, '')
    const body = taskBody(task)
    if (body.length > 0) lines.push(body, '')
  }
}

/**
 * The markdown of the notes for the tasks finished inside [from, to]: grouped by repo (sorted, tasks without one under
 * "Other" last), newest task first inside each group.
 */
export function buildReleaseNotes(input: {
  readonly tasks: readonly ReleaseNoteTask[]
  readonly from: number
  readonly to: number
}): string {
  const released = input.tasks.filter((task) => task.doneAt >= input.from && task.doneAt <= input.to)
  const lines: string[] = [
    '# Release notes',
    '',
    `${formatLocalDate(input.from)} – ${formatLocalDate(input.to)}`,
    ''
  ]
  if (released.length === 0) {
    lines.push('No tasks were finished in this range.')
    return `${lines.join('\n')}\n`
  }

  const byRepo = new Map<string, ReleaseNoteTask[]>()
  const others: ReleaseNoteTask[] = []
  for (const task of released) {
    const repoName = task.repoName?.trim() ?? ''
    if (repoName.length === 0) {
      others.push(task)
      continue
    }
    const group = byRepo.get(repoName) ?? []
    group.push(task)
    byRepo.set(repoName, group)
  }

  for (const repoName of [...byRepo.keys()].sort(compareText)) {
    lines.push(`## ${repoName}`, '')
    pushTasks(lines, byRepo.get(repoName) ?? [])
  }
  if (others.length > 0) {
    lines.push('## Other', '')
    pushTasks(lines, others)
  }

  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return `${lines.join('\n')}\n`
}
