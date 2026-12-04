// D122: the files a sub-task says it will touch, and whether two sub-tasks could collide. Pure: no Node, no DOM, no
// IO. The Tech Lead declares a scope per sub-task (officeTools), the tasks store keeps it, and a task whose scope
// overlaps a running one waits instead of writing over it. Unclear scopes count as overlapping: waiting is cheap.
import { matchGlob } from './officeRisk'
import { OFFICE_SCOPE_ITEM_MAX, OFFICE_SCOPE_MAX } from './officeTypes'

/** D122: trims and unifies separators, without changing the case (validateScope keeps what the person typed). */
function cleanPath(value: string): string {
  let path = value.trim().replace(/\\/g, '/')
  while (path.startsWith('./')) path = path.slice(2)
  return path
}

/** D122: the comparable form: forward slashes, lowercased (repo paths on Windows are case-insensitive). */
function comparable(value: string): string {
  return cleanPath(value).toLowerCase()
}

function isGlob(value: string): boolean {
  return value.includes('*') || value.includes('?')
}

/**
 * D122: checks a declared scope and returns it trimmed (backslashes become forward slashes). Every item must be a
 * repo-relative path or glob of 1 to 200 characters, without a drive letter, a leading slash or a ".." segment, so a
 * scope can never point outside the worktree. Throws a plain Error naming the item.
 */
export function validateScope(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw new Error('A scope must be a list of file paths or globs.')
  if (raw.length === 0 || raw.length > OFFICE_SCOPE_MAX) {
    throw new Error(`A scope needs 1 to ${OFFICE_SCOPE_MAX} file paths or globs.`)
  }
  return raw.map((item, index) => {
    const where = `Scope item ${index + 1}`
    if (typeof item !== 'string') throw new Error(`${where} must be text.`)
    const path = cleanPath(item)
    if (path.length === 0) throw new Error(`${where} is empty.`)
    if (path.length > OFFICE_SCOPE_ITEM_MAX) {
      throw new Error(`${where} is longer than ${OFFICE_SCOPE_ITEM_MAX} characters.`)
    }
    if (/^[A-Za-z]:/.test(path)) throw new Error(`${where} must be relative to the repo, with no drive letter.`)
    if (path.startsWith('/')) throw new Error(`${where} must be relative to the repo, with no leading slash.`)
    if (path.split('/').includes('..')) throw new Error(`${where} must not go up with "..".`)
    return path
  })
}

/** D122: `folder` is the same path as `path` or one of its parent folders (whole segments, so src/a is not src/ab). */
function folderPrefix(folder: string, path: string): boolean {
  const left = comparable(folder).replace(/\/+$/, '')
  const right = comparable(path)
  return left.length > 0 && (right === left || right.startsWith(`${left}/`))
}

/** D122: the folder part of a glob before its first wildcard ("" when the wildcard comes first). */
function staticPrefix(glob: string): string {
  const pattern = comparable(glob)
  const wildcard = pattern.search(/[*?]/)
  const head = wildcard < 0 ? pattern : pattern.slice(0, wildcard)
  const slash = head.lastIndexOf('/')
  return slash < 0 ? '' : head.slice(0, slash + 1)
}

/**
 * D122: a glob and a path could collide when the glob matches the path, or when either one's folder sits inside the
 * other's (a literal folder like "src/a" versus "src/a/**", or a glob over "src/**" versus "src/a"). A scope cannot say
 * whether a plain path is a file or a folder, so this side errs on overlapping: two tasks wait instead of colliding.
 */
function globTouchesPath(glob: string, path: string): boolean {
  if (matchGlob(glob, path)) return true
  const prefix = staticPrefix(glob)
  return prefix.length > 0 && (folderPrefix(path, prefix) || folderPrefix(prefix, path))
}

/** D122: two globs collide when their static prefixes overlap; an empty prefix (wildcard first) could be anywhere. */
function globsOverlap(first: string, second: string): boolean {
  const left = staticPrefix(first)
  const right = staticPrefix(second)
  if (left.length === 0 || right.length === 0) return true
  return left.startsWith(right) || right.startsWith(left)
}

function itemsOverlap(first: string, second: string): boolean {
  const firstGlob = isGlob(first)
  const secondGlob = isGlob(second)
  if (!firstGlob && !secondGlob) return folderPrefix(first, second) || folderPrefix(second, first)
  if (firstGlob && !secondGlob) return globTouchesPath(first, second)
  if (!firstGlob && secondGlob) return globTouchesPath(second, first)
  return globsOverlap(first, second)
}

/**
 * D122: whether two declared scopes could touch the same files. Same path, a folder that contains the other, or a glob
 * matching the other side counts. An empty or absent scope means the files are unknown, so it overlaps everything.
 */
export function scopesOverlap(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  const left = (a ?? []).map(cleanPath).filter((path) => path.length > 0)
  const right = (b ?? []).map(cleanPath).filter((path) => path.length > 0)
  // D122: "" and "." both mean the repo root, i.e. the files are unknown; that overlaps everything.
  if (left.length === 0 || right.length === 0 || left.includes('.') || right.includes('.')) return true
  return left.some((first) => right.some((second) => itemsOverlap(first, second)))
}
