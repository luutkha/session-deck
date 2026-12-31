// D120: past tasks like a new one, so the Tech Lead can read their reports before planning. Pure: word overlap only.
import type { OfficeTaskStatus } from '../../shared/officeTypes'

/** Words that say nothing about the work; they only add noise to the title/description overlap. */
const STOPWORDS = new Set([
  'this',
  'that',
  'with',
  'from',
  'into',
  'your',
  'have',
  'will',
  'when',
  'then',
  'they',
  'them',
  'their',
  'there',
  'these',
  'those',
  'what',
  'which',
  'where',
  'while',
  'should',
  'would',
  'could',
  'must',
  'been',
  'being',
  'were',
  'also',
  'only',
  'more',
  'most',
  'some',
  'such',
  'than',
  'about',
  'after',
  'before',
  'over',
  'under',
  'each',
  'every',
  'other',
  'same',
  'very',
  'just',
  'make',
  'makes',
  'made',
  'need',
  'needs',
  'using',
  'used',
  'onto',
  'upon',
  'does',
  'doing'
])

export interface SimilarTask {
  readonly id: string
  readonly title: string
  readonly reportSummary?: string
  /** Jaccard overlap of the title+description words, 0..1. */
  readonly score: number
}

type TaskLike = { readonly id: string; readonly title: string; readonly description: string }
type PastTaskLike = TaskLike & { readonly status: OfficeTaskStatus; readonly reportSummary?: string }

/** The meaningful words of a task: lowercased, 4+ letters, stopwords dropped. */
function wordsOf(task: TaskLike): ReadonlySet<string> {
  const words = new Set<string>()
  for (const word of `${task.title} ${task.description}`.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    if (!STOPWORDS.has(word)) words.add(word)
  }
  return words
}

/** Jaccard score: shared words over all words. Two empty sets share nothing. */
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const word of a) {
    if (b.has(word)) shared += 1
  }
  return shared / (a.size + b.size - shared)
}

/** D120: the finished tasks most like this one (never itself), best first, at most `limit`. */
export function similarTasks(task: TaskLike, past: readonly PastTaskLike[], limit = 3): readonly SimilarTask[] {
  const wanted = wordsOf(task)
  const scored: { readonly task: PastTaskLike; readonly score: number }[] = []
  for (const candidate of past) {
    if (candidate.id === task.id || candidate.status !== 'done') continue
    const score = jaccard(wanted, wordsOf(candidate))
    if (score < 0.12) continue
    scored.push({ task: candidate, score })
  }
  // Stable sort: equal scores keep the order the store gave, so the section is deterministic.
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, Math.max(0, limit)).map(({ task: candidate, score }) => ({
    id: candidate.id,
    title: candidate.title,
    score,
    ...(candidate.reportSummary !== undefined ? { reportSummary: candidate.reportSummary } : {})
  }))
}

/** D120: the prompt section for similar tasks ('' when none); their report summaries are what the Tech Lead needs. */
export function similarTasksSection(list: readonly SimilarTask[]): string {
  if (list.length === 0) return ''
  const lines = ['Similar finished tasks (read their reports with office_get_task):']
  for (const item of list) {
    const summary = (item.reportSummary ?? '').trim().slice(0, 200)
    lines.push(`- ${item.id} ${item.title}${summary.length > 0 ? `: ${summary}` : ''}`)
  }
  return lines.join('\n')
}

/** D144: at most this many project-memory lessons ride in a brief. */
export const BRIEF_LESSONS_MAX = 8

/** A stored lesson line: "YYYY-MM-DD [repo] text" (appendLessons in officeWiring.ts writes it). */
const LESSON_LINE = /^\S+\s+\[([^\]]+)\]\s+([\s\S]*)$/

/**
 * D144: the lessons worth a brief: of one of the task's repos (or "general", or any repo when the task has none) and
 * sharing at least one meaningful word with its title and description; the newest `max`, oldest first like the file.
 * Before D144 every brief carried the last 15 lessons of every repo.
 */
export function lessonsForBrief(
  lessons: readonly string[],
  task: Pick<TaskLike, 'title' | 'description'>,
  repoNames: readonly string[],
  max = BRIEF_LESSONS_MAX
): readonly string[] {
  const taskWords = wordsOf({ id: '', title: task.title, description: task.description })
  if (taskWords.size === 0 || max <= 0) return []
  const repos = new Set(repoNames.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0))
  const picked: string[] = []
  for (let index = lessons.length - 1; index >= 0 && picked.length < max; index -= 1) {
    const lesson = lessons[index] ?? ''
    const match = LESSON_LINE.exec(lesson)
    const tag = match?.[1]?.trim().toLowerCase() ?? 'general'
    if (tag !== 'general' && repos.size > 0 && !repos.has(tag)) continue
    const words = wordsOf({ id: '', title: match?.[2] ?? lesson, description: '' })
    if (![...words].some((word) => taskWords.has(word))) continue
    picked.push(lesson)
  }
  return picked.reverse()
}
