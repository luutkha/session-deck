// Office mode (D120): how an office repository builds, tests and prepares a new worktree. One editor per repo, reused by
// the Office setup screen's "Repo commands" section and by the Repositories rows; every keystroke edits the DRAFT that
// OfficeSetup saves in one go. The limits and the inline problems are the same ones main refuses on save.

import { useEffect, useState, type ReactElement } from 'react'
import { Terminal } from 'lucide-react'
import type { OfficeRepoView, OfficeSettingsFile } from '../../shared/officeTypes'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  COPY_FILES_MAX,
  COPY_FILE_PATH_MAX,
  OFFICE_REPO_COMMAND_FIELDS,
  REPO_COMMAND_MAX,
  repoCommandsFor,
  repoCommandsProblems,
  setRepoCommand,
  setRepoCopyFiles,
  type OfficeRepoCommandField
} from './officeEditorLogic'

export interface OfficeRepoCommandsEditorProps {
  readonly settings: OfficeSettingsFile
  readonly repo: OfficeRepoView
  readonly onChange: (next: OfficeSettingsFile) => void
  /** Keeps the DOM ids unique when two screens render the same repo (the setup section and the Team tab). */
  readonly idScope?: string
}

/** What each command is for, and where it runs. */
const FIELD_LABELS: Readonly<Record<OfficeRepoCommandField, { readonly label: string; readonly hint: string }>> = {
  test: { label: 'Test command', hint: 'The Tester and the developer run this.' },
  build: { label: 'Build command', hint: 'How the repo is built before it ships.' },
  setup: { label: 'Setup command', hint: 'Runs once in each new worktree.' }
}

/** A repo id is a slug already, but it may carry a colon or a slash: keep the DOM id safe. */
function fieldId(scope: string, repoId: string, suffix: string): string {
  return `${scope}-${repoId.replace(/[^A-Za-z0-9_-]/g, '-')}-${suffix}`
}

/** One shell command line; a paste longer than one command is refused inline instead of reaching main. */
function CommandField({
  id,
  label,
  hint,
  value,
  problem,
  onChange
}: {
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly value: string
  readonly problem: string | null
  readonly onChange: (value: string) => void
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id} className="text-[11px] font-medium text-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="text"
        value={value}
        onChange={(event): void => onChange(event.target.value)}
        placeholder="not set"
        aria-label={label}
        aria-invalid={problem !== null}
        spellCheck={false}
        className="h-7 font-mono text-[11px]"
      />
      <p className="text-[10px] leading-snug text-muted-foreground">{hint}</p>
      {problem !== null ? (
        <p role="alert" className="text-[10px] text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  )
}

export function OfficeRepoCommandsEditor({
  settings,
  repo,
  onChange,
  idScope = 'office'
}: OfficeRepoCommandsEditorProps): ReactElement {
  const commands = repoCommandsFor(settings, repo.id)
  const problems = repoCommandsProblems(commands)
  const storedCopyText = commands.copyFiles.join('\n')
  // The parsed list loses the line the person is about to type on; while the field has focus it keeps its own text.
  const [copyText, setCopyText] = useState<string>(storedCopyText)
  const [editingCopy, setEditingCopy] = useState<boolean>(false)

  useEffect((): void => {
    if (!editingCopy) setCopyText(storedCopyText)
  }, [editingCopy, storedCopyText])

  const copyId = fieldId(idScope, repo.id, 'copy')

  return (
    <div data-office-repo-commands-editor={repo.id} className="flex flex-col gap-2">
      <div className="grid gap-x-3 gap-y-2 sm:grid-cols-3">
        {OFFICE_REPO_COMMAND_FIELDS.map((field): ReactElement => (
          <CommandField
            key={field}
            id={fieldId(idScope, repo.id, field)}
            label={FIELD_LABELS[field].label}
            hint={FIELD_LABELS[field].hint}
            value={commands[field]}
            problem={problems[field]}
            onChange={(value): void => onChange(setRepoCommand(settings, repo.id, field, value))}
          />
        ))}
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor={copyId} className="text-[11px] font-medium text-foreground">
          Copy into new worktrees
        </Label>
        <Textarea
          id={copyId}
          value={copyText}
          data-office-repo-copy-files={repo.id}
          aria-label="Files copied into a new worktree"
          aria-invalid={problems.copyFiles !== null}
          placeholder={'.env'}
          spellCheck={false}
          className="min-h-16 font-mono text-[11px]"
          onFocus={(): void => setEditingCopy(true)}
          onBlur={(): void => setEditingCopy(false)}
          onChange={(event): void => {
            setCopyText(event.target.value)
            onChange(setRepoCopyFiles(settings, repo.id, event.target.value))
          }}
        />
        <p className="text-[10px] leading-snug text-muted-foreground">
          One relative path per line, e.g. .env (at most {String(COPY_FILES_MAX)} paths of{' '}
          {String(COPY_FILE_PATH_MAX)} characters).
        </p>
        {problems.copyFiles !== null ? (
          <p role="alert" className="text-[10px] text-destructive">
            {problems.copyFiles}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export interface OfficeSetupRepoCommandsProps {
  readonly settings: OfficeSettingsFile
  readonly repos: readonly OfficeRepoView[]
  readonly onChange: (next: OfficeSettingsFile) => void
}

/** The "Repo commands" section of the Office setup screen: one block per office repo. */
export function OfficeSetupRepoCommands({
  settings,
  repos,
  onChange
}: OfficeSetupRepoCommandsProps): ReactElement {
  return (
    <section
      data-office-repo-commands=""
      aria-labelledby="office-repo-commands-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <Terminal className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-repo-commands-title" className="text-[13px] font-semibold tracking-tight">
          Repo commands
        </h2>
        <span className="text-[11px] text-muted-foreground">
          How each repository builds, tests and prepares a developer&apos;s worktree.
        </span>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {repos.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-2 py-4 text-center text-[11px] italic text-muted-foreground/60">
            Add a repository first, then say how it builds and tests.
          </p>
        ) : (
          repos.map((repo): ReactElement => (
            <div
              key={repo.id}
              data-office-repo-commands-row={repo.id}
              className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/60 bg-background/60 p-2.5"
            >
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-[12px] font-medium leading-snug">{repo.name}</span>
                <span className="truncate text-[10px] text-muted-foreground/70" title={repo.path}>
                  {repo.path}
                </span>
              </div>
              <OfficeRepoCommandsEditor
                settings={settings}
                repo={repo}
                onChange={onChange}
                idScope="office-setup-repo"
              />
            </div>
          ))
        )}

        <p className="text-[11px] text-muted-foreground">
          Empty fields are not run. The setup command runs once in a new worktree, after the copied files are in
          place; a command must be one line of at most {String(REPO_COMMAND_MAX)} characters.
        </p>
      </div>
    </section>
  )
}
