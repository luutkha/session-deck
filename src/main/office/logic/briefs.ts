// Office mode (D119): the brief helpers (a long brief goes to a file, the session gets a pointer to it).

/** D119: a brief longer than this is written to a file and the session gets its path (send_prompt's 4000 cap). */
export const OFFICE_BRIEF_FILE_MAX = 3500

/** D119: true when the text must go to the briefs folder instead of the session. */
export function briefNeedsFile(text: string): boolean {
  return text.length > OFFICE_BRIEF_FILE_MAX
}

/** D119: the first non-empty line of a brief, kept in the pointer so the session knows what it is about. */
export function firstBriefLine(text: string): string {
  const line = text.split(/\r?\n/).find((candidate) => candidate.trim().length > 0)
  return (line ?? '').trim()
}

/** D119: what the session is told when its full brief was written to a file. */
export function briefPointerText(path: string, text: string): string {
  return `[Office] Your full brief is in this file; read it completely before you act: ${path}\n${firstBriefLine(text)}`
}
