// Office mode (D102, D103): the Repositories section. The office works on the repos listed here; a new task picks one
// and its developer gets its own worktree. "Add repository" remembers any git folder, the second picker reuses a
// Code-mode repo. D103: each row builds the advisers' knowledge from that folder through Jarvis.

import { useState, type ReactElement } from 'react'
import { FolderGit2, Github, Loader2, Plus, Trash2 } from 'lucide-react'
import type { OfficeKnowledgeEntry, OfficeRepoView, OfficeSettingsFile } from '../../shared/officeTypes'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { useSharedNow } from '../state/useClock'
import { formatAgo, knowledgeFor } from './officeLogic'
import { OfficeRepoCommandsEditor } from './OfficeSetupRepoCommands'

/** Refresh "built 5 min ago" on the same 30 s cadence as the rest of the app. */
const NOW_REFRESH_MS = 30_000

export interface OfficeReposProps {
  readonly repos: readonly OfficeRepoView[]
  readonly availableRepos: readonly OfficeRepoView[]
  /** D103: every knowledge build, newest first (OfficeSnapshot.knowledge). */
  readonly knowledge: readonly OfficeKnowledgeEntry[]
  /** D104: how many lessons the project memory holds (OfficeSnapshot.lessonsCount). */
  readonly lessonsCount: number
  readonly busy: boolean
  readonly onAddRepo: (folder: string) => Promise<void>
  readonly onRemoveRepo: (repoId: string) => Promise<void>
  readonly onBuildKnowledge: (folder: string) => Promise<void>
  /** D105: turns the repo's open GitHub issues into backlog tasks. */
  readonly onImportIssues: (repoId: string) => Promise<void>
  /**
   * D120: the settings draft, so a row can edit its build/test/setup commands. Optional: the row shows them only when the
   * parent owns a draft it can save (the Office setup screen always does; the Team tab passes its own).
   */
  readonly settings?: OfficeSettingsFile
  readonly onChangeSettings?: (next: OfficeSettingsFile) => void
}

/** The one-line build state of a repo: never built, building now, or ready with its age and Jarvis's summary. */
function KnowledgeState({
  entry,
  now
}: {
  readonly entry: OfficeKnowledgeEntry | undefined
  readonly now: number
}): ReactElement {
  if (entry === undefined) {
    return (
      <span data-office-knowledge-status="none" className="text-[10px] text-muted-foreground/60">
        No knowledge yet
      </span>
    )
  }
  if (entry.status === 'building') {
    return (
      <span
        data-office-knowledge-status="building"
        className="flex items-center gap-1 text-[10px] text-muted-foreground/80"
      >
        <Loader2 className="size-2.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        Jarvis is building the knowledge…
      </span>
    )
  }
  return (
    <span
      data-office-knowledge-status="ready"
      className="text-[10px] text-muted-foreground/80"
      // The summary is a paragraph, so it belongs in the tooltip and not on the row.
      title={entry.summary}
    >
      Knowledge built {formatAgo(now, entry.finishedAt ?? entry.startedAt)}
    </span>
  )
}

export function OfficeRepos(props: OfficeReposProps): ReactElement {
  const {
    repos,
    availableRepos,
    knowledge,
    lessonsCount,
    busy,
    onAddRepo,
    onRemoveRepo,
    onBuildKnowledge,
    onImportIssues,
    settings,
    onChangeSettings
  } = props
  // '' is the empty choice: Radix shows the placeholder then and no item may have an empty value.
  const [reuseChoice, setReuseChoice] = useState<string>('')
  // Which row runs the issue import now: gh can take a few seconds, and the other rows stay usable meanwhile.
  const [importingId, setImportingId] = useState<string | null>(null)
  const now = useSharedNow(NOW_REFRESH_MS)

  const officeIds = new Set(repos.map((repo) => repo.id))
  const candidates = availableRepos.filter((repo) => !officeIds.has(repo.id))

  async function addFolder(): Promise<void> {
    try {
      const folder = await window.api.pickFolder()
      if (folder === null) return
      await onAddRepo(folder)
    } catch {
      // The picker itself failed (or was dismissed): the hook shows the error of a real add.
    }
  }

  async function reuse(repoId: string): Promise<void> {
    const repo = candidates.find((candidate) => candidate.id === repoId)
    setReuseChoice('')
    if (repo === undefined) return
    await onAddRepo(repo.path)
  }

  async function importIssues(repoId: string): Promise<void> {
    setImportingId(repoId)
    try {
      // The hook sets the banner error itself; the row only has to stop its spinner.
      await onImportIssues(repoId)
    } catch {
      // A thrown error already reached the banner; nothing else to do on the row.
    } finally {
      setImportingId((current) => (current === repoId ? null : current))
    }
  }

  return (
    <section
      data-office-repos=""
      aria-labelledby="office-repos-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <FolderGit2 className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-repos-title" className="text-[13px] font-semibold tracking-tight">
          Repositories
        </h2>
        <span className="text-[11px] text-muted-foreground">
          {repos.length} {repos.length === 1 ? 'repository' : 'repositories'}
        </span>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {repos.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-2 py-4 text-center text-[11px] italic text-muted-foreground/60">
            No repository yet. Add one so developers get their own worktree of it.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {repos.map((repo) => {
              const build = knowledgeFor(knowledge, repo.path)
              const building = build?.status === 'building'
              return (
                <li
                  key={repo.id}
                  data-office-repo={repo.id}
                  className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="block truncate text-[12px] font-medium leading-snug">
                        {repo.name}
                      </span>
                      <span className="block truncate text-[10px] text-muted-foreground/70" title={repo.path}>
                        {repo.path}
                      </span>
                      <KnowledgeState entry={build} now={now} />
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-office-build-knowledge={repo.id}
                      className="shrink-0"
                      title={
                        build === undefined
                          ? "Ask Jarvis to scan this repository into every adviser's knowledge hub"
                          : 'Ask Jarvis to scan this repository again'
                      }
                      // A second build while Jarvis is still writing would interleave the notes.
                      disabled={busy || building}
                      onClick={(): void => {
                        void onBuildKnowledge(repo.path)
                      }}
                    >
                      {building ? (
                        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : null}
                      {build === undefined ? 'Build knowledge' : 'Rebuild'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-office-import-issues={repo.id}
                      className="shrink-0"
                      title="Import this repository's open GitHub issues as backlog tasks (a re-import updates them)"
                      disabled={busy || importingId === repo.id}
                      onClick={(): void => {
                        void importIssues(repo.id)
                      }}
                    >
                      {importingId === repo.id ? (
                        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : (
                        <Github aria-hidden="true" />
                      )}
                      Import issues
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${repo.name}`}
                      title="Remove from the office (the folder stays on disk)"
                      disabled={busy}
                      onClick={(): void => {
                        void onRemoveRepo(repo.id)
                      }}
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </Button>
                  </div>

                  {/* D120: how this repo builds and tests, saved with the rest of the setup. */}
                  {settings !== undefined && onChangeSettings !== undefined ? (
                    <OfficeRepoCommandsEditor
                      settings={settings}
                      repo={repo}
                      onChange={onChangeSettings}
                      idScope="office-repos-repo"
                    />
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-office-add-repo=""
            disabled={busy}
            onClick={(): void => {
              void addFolder()
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add repository
          </Button>

          {candidates.length > 0 ? (
            <Select
              value={reuseChoice}
              onValueChange={(repoId: string): void => {
                void reuse(repoId)
              }}
              disabled={busy}
            >
              <SelectTrigger size="sm" aria-label="Add an existing repo" className="w-56 text-xs">
                <SelectValue placeholder="Add an existing repo" />
              </SelectTrigger>
              <SelectContent position="popper">
                {candidates.map((repo) => (
                  <SelectItem key={repo.id} value={repo.id} className="text-xs">
                    {repo.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        <p className="text-[11px] text-muted-foreground">
          A task with a repository gives its developer a branch and worktree of it.
        </p>

        {/* D103: the manual/ note is the promise that matters: Jarvis must never overwrite the person's own notes. */}
        <p className="text-[11px] text-muted-foreground">
          Jarvis scans the repository and writes notes for every adviser into its knowledge hub. Your own notes in
          each hub&apos;s manual/ folder are kept.
        </p>

        {/* D104: the Tech Lead's project memory, beside the knowledge builds it comes from. */}
        <p data-office-lessons="" className="text-[11px] text-muted-foreground">
          Project memory: {lessonsCount} {lessonsCount === 1 ? 'lesson' : 'lessons'}
        </p>
      </div>
    </section>
  )
}
