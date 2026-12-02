// Office mode (D120): "Import Jira tickets" in the New task form. Only shown when the person wrote a Jira guide. The
// dialog parses comma/space/newline separated ids, shows the bad ones and sends the valid ones to main.

import { useState, type ReactElement } from 'react'
import { ClipboardList, Loader2 } from 'lucide-react'
import type { OfficeRepoView } from '../../shared/officeTypes'
import { OFFICE_JIRA_IMPORT_MAX } from '../../shared/officeTypes'
import { errorMessage } from '../../shared/guards'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { jiraImportTooLarge, parseJiraTicketIds } from './officeLogic'

/** The Select cannot hold '' as an item value, so "no repository" gets a sentinel. */
const NO_REPO = '__no-repo__'

export interface OfficeJiraImportProps {
  readonly repos: readonly OfficeRepoView[]
  readonly busy: boolean
}

export function OfficeJiraImport({ repos, busy }: OfficeJiraImportProps): ReactElement {
  const [open, setOpen] = useState<boolean>(false)
  const [raw, setRaw] = useState<string>('')
  const [repoChoice, setRepoChoice] = useState<string>(NO_REPO)
  const [importing, setImporting] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const parsed = parseJiraTicketIds(raw)
  const tooMany = jiraImportTooLarge(parsed.ids.length)
  const canImport =
    parsed.ids.length > 0 && parsed.invalid.length === 0 && !tooMany && !importing && !busy

  async function runImport(): Promise<void> {
    if (!canImport) return
    setImporting(true)
    setError(null)
    try {
      await window.api.officeImportJira(
        parsed.ids,
        repoChoice === NO_REPO ? null : repoChoice
      )
      setOpen(false)
      setRaw('')
      setRepoChoice(NO_REPO)
    } catch (err: unknown) {
      setError(errorMessage(err))
    } finally {
      setImporting(false)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-office-jira-import=""
        className="h-7 px-2 text-[10px]"
        disabled={busy}
        onClick={(): void => {
          setError(null)
          setOpen(true)
        }}
      >
        <ClipboardList className="size-3.5" aria-hidden="true" />
        Import Jira tickets
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-office-jira-dialog="" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Import Jira tickets</DialogTitle>
            <DialogDescription>
              One task per ticket, in the backlog. Ticket ids are like ABC-123; separate them with commas,
              spaces or new lines.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-2">
            <Label htmlFor="office-jira-ids" className="text-[13px] font-medium text-foreground">
              Ticket ids
            </Label>
            <Textarea
              id="office-jira-ids"
              data-office-jira-ids=""
              value={raw}
              onChange={(event): void => setRaw(event.target.value)}
              placeholder="ABC-123, ABC-124"
              autoComplete="off"
              className="min-h-20 text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              {parsed.ids.length} / {OFFICE_JIRA_IMPORT_MAX} tickets
              {parsed.invalid.length > 0
                ? ` · not a ticket id: ${parsed.invalid.join(', ')}`
                : ''}
            </p>
            {tooMany ? (
              <p role="alert" className="text-[11px] text-destructive">
                Import {OFFICE_JIRA_IMPORT_MAX} tickets at most.
              </p>
            ) : null}
            {parsed.invalid.length > 0 ? (
              <p role="alert" data-office-jira-invalid="" className="text-[11px] text-destructive">
                Fix these before importing: {parsed.invalid.join(', ')}
              </p>
            ) : null}

            <div className="flex flex-col gap-1">
              <span className="text-[13px] font-medium text-foreground">Repository (optional)</span>
              <Select value={repoChoice} onValueChange={setRepoChoice}>
                <SelectTrigger
                  size="sm"
                  data-office-jira-repo=""
                  aria-label="Repository for the imported tickets"
                  className="w-64 max-w-full text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_REPO} className="text-xs">
                    No repository
                  </SelectItem>
                  {repos.map((repo) => (
                    <SelectItem key={repo.id} value={repo.id} className="text-xs">
                      {repo.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {error !== null ? (
              <p role="alert" data-office-jira-error="" className="text-[11px] text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={importing}
              onClick={(): void => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              data-office-jira-run=""
              disabled={!canImport}
              onClick={(): void => {
                void runImport()
              }}
            >
              {importing ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Importing...
                </>
              ) : (
                'Import'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
