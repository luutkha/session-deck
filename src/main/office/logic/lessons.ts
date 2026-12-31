// Office mode (D104): the project memory (lessons of finished tasks) and the inbox summary of a report.

/** The first line of the completion report, short enough for one inbox row. */
export const REPORT_SUMMARY_MAX = 300

// ---- D104: the project memory (lessons of finished tasks) -------------------------------------------------------

/** The memory file's name, in the Tech Lead's knowledge hub. */
export const LESSONS_FILE = 'project-memory.md'

/** The header above the lessons; the file is rewritten from the lessons, so the header is never duplicated. */
export const LESSONS_HEADER = '# Project memory (lessons from finished tasks)'

/** The newest lessons kept: enough history to matter, short enough to stay readable. */
export const LESSONS_MAX = 200

/** A lesson is one line: a newline in what the Tech Lead passed would break the list into two entries. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The lesson entries of the memory file, oldest first: every "- " line, without its marker. */
export function parseLessons(fileText: string | null): readonly string[] {
  if (fileText === null) return []
  const lessons: string[] = []
  for (const rawLine of fileText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('- ')) continue
    const lesson = line.slice(2).trim()
    if (lesson.length > 0) lessons.push(lesson)
  }
  return lessons
}

/**
 * The whole memory file after appending one line per new lesson and keeping the newest `max`. It is rebuilt from the
 * parsed lessons, so a hand-edited header or a stray line cannot duplicate itself or push a lesson out by accident.
 */
export function appendLessons(fileText: string | null, lines: readonly string[], max: number): string {
  const added = lines.map(oneLine).filter((line) => line.length > 0)
  const kept = [...parseLessons(fileText), ...added].slice(-Math.max(0, max))
  return `${[LESSONS_HEADER, ...kept.map((lesson) => `- ${lesson}`)].join('\n')}\n`
}

/**
 * The inbox summary of a completion report (D102): the first non-empty, non-heading lines, as one line. Headings and
 * list markers are dropped because the inbox shows plain text, not markdown.
 */
export function reportSummary(markdown: string): string {
  const lines: string[] = []
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    // The inbox shows plain text: list markers and emphasis would read as noise there.
    lines.push(line.replace(/^[-*+]\s+/, '').replace(/\*\*|__/g, ''))
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, REPORT_SUMMARY_MAX)
}
