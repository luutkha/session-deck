// Office mode (D102): the Repositories section. The office works on the repos listed here; a new task picks one and its
// developer gets its own worktree. "Add repository" remembers any git folder, the second picker reuses a Code-mode repo.

import { useState, type ReactElement } from 'react'
import { FolderGit2, Plus, Trash2 } from 'lucide-react'
import type { OfficeRepoView } from '../../shared/officeTypes'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'

export interface OfficeReposProps {
  readonly repos: readonly OfficeRepoView[]
  readonly availableRepos: readonly OfficeRepoView[]
  readonly busy: boolean
  readonly onAddRepo: (folder: string) => Promise<void>
  readonly onRemoveRepo: (repoId: string) => Promise<void>
}

export function OfficeRepos(props: OfficeReposProps): ReactElement {
  const { repos, availableRepos, busy, onAddRepo, onRemoveRepo } = props
  // '' is the empty choice: Radix shows the placeholder then and no item may have an empty value.
  const [reuseChoice, setReuseChoice] = useState<string>('')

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
            {repos.map((repo) => (
              <li
                key={repo.id}
                data-office-repo={repo.id}
                className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium leading-snug">
                    {repo.name}
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground/70" title={repo.path}>
                    {repo.path}
                  </span>
                </span>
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
              </li>
            ))}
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
      </div>
    </section>
  )
}
