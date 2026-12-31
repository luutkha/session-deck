import type { ReactElement, Ref } from 'react'
import { exampleProjectPath } from '../platform'
import { FolderOpen, History } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { AgentPicker } from '../components/AgentPicker'
import { cliAgentById } from '../../shared/cliAgents'
import type { AgentKind, Group, StatusDef } from '../../shared/types'
import { defaultNameFromFolder, MAX_CURSOR_MODEL_LENGTH, MAX_OPENCODE_MODEL_LENGTH } from './dialogLogic'
import { NewSessionMoreFields } from './NewSessionMoreFields'

export { NEW_GROUP_CHOICE, NO_VALUE_CHOICE } from './NewSessionMoreFields'

export interface NewSessionFieldsProps {
  readonly agent: AgentKind
  readonly folder: string
  readonly name: string
  readonly groupChoice: string
  readonly statusChoice: string
  readonly argsRaw: string
  readonly modelRaw: string
  readonly remoteControl: boolean
  /** D79: OpenCode only; false = yolo (the default everywhere), true = ask before running tools. */
  readonly askPermissions: boolean
  readonly modelError: string | null
  readonly newGroupName: string
  readonly groups: readonly Group[]
  readonly statuses: readonly StatusDef[]
  readonly busy: boolean
  readonly folderInputRef: Ref<HTMLInputElement>
  /** D142: folders of the person's sessions, most recent first (empty = no Recent button). */
  readonly recentFolders: readonly string[]
  /** D142: the "More options" fold and the summary its closed row shows. */
  readonly moreOpen: boolean
  readonly onMoreOpenChange: (open: boolean) => void
  readonly moreSummary: string
  readonly onAgentChange: (agent: AgentKind) => void
  /** D92: an extra agent CLI chosen in the picker (registry id), and its change handler. */
  readonly cliAgent?: string | undefined
  readonly onCliAgentChange?: (cliAgent: string) => void
  readonly onFolderChange: (value: string) => void
  readonly onBrowse: () => void
  readonly onNameChange: (value: string) => void
  readonly onGroupChange: (value: string) => void
  readonly onNewGroupNameChange: (value: string) => void
  readonly onStatusChange: (value: string) => void
  readonly onArgsChange: (value: string) => void
  readonly onModelChange: (value: string) => void
  readonly onRemoteControlChange: (value: boolean) => void
  readonly onAskPermissionsChange: (value: boolean) => void
}

const LABEL_CLASS = 'text-[11px] text-muted-foreground'
const INPUT_CLASS = 'h-8 text-xs'

/** D142: the quick form: Agent, Folder (with Recent), Name, the model for OpenCode/Cursor, then More options. */
export function NewSessionFields(props: NewSessionFieldsProps): ReactElement {
  const { agent, name, folder, busy, cliAgent, onCliAgentChange } = props
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <span className={LABEL_CLASS}>Agent</span>
        <AgentPicker
          value={agent}
          onChange={props.onAgentChange}
          cliAgent={cliAgent}
          {...(onCliAgentChange !== undefined ? { onCliChange: onCliAgentChange } : {})}
          disabled={busy}
          ariaLabel="Agent"
        />
      </div>

      <FolderField {...props} />

      <div className="space-y-1">
        <Label htmlFor="new-session-name" className={LABEL_CLASS}>
          Name (optional)
        </Label>
        <Input
          id="new-session-name"
          type="text"
          value={name}
          onChange={(event) => props.onNameChange(event.target.value)}
          placeholder={defaultNameFromFolder(folder)}
          maxLength={100}
          className={INPUT_CLASS}
        />
      </div>

      {agent === 'opencode' || agent === 'cursor' ? <ModelField {...props} /> : null}
      {agent !== 'opencode' && agent !== 'cursor' && cliAgent !== undefined ? (
        <p className="text-[11px] text-muted-foreground" data-cli-agent-note="">
          Runs the {cliAgentById(cliAgent)?.label ?? 'agent'} CLI in a terminal, with its own auto-approve option. It shows as running (no working or needs-input state) and does not resume after a restart.
        </p>
      ) : null}

      <NewSessionMoreFields
        open={props.moreOpen}
        onOpenChange={props.onMoreOpenChange}
        summary={props.moreSummary}
        agent={agent}
        cliAgent={cliAgent}
        groupChoice={props.groupChoice}
        statusChoice={props.statusChoice}
        argsRaw={props.argsRaw}
        remoteControl={props.remoteControl}
        askPermissions={props.askPermissions}
        newGroupName={props.newGroupName}
        groups={props.groups}
        statuses={props.statuses}
        onGroupChange={props.onGroupChange}
        onNewGroupNameChange={props.onNewGroupNameChange}
        onStatusChange={props.onStatusChange}
        onArgsChange={props.onArgsChange}
        onRemoteControlChange={props.onRemoteControlChange}
        onAskPermissionsChange={props.onAskPermissionsChange}
      />
    </div>
  )
}

function FolderField({ folder, busy, folderInputRef, recentFolders, onFolderChange, onBrowse }: NewSessionFieldsProps): ReactElement {
  return (
    <div className="space-y-1">
      <Label htmlFor="new-session-folder" className={LABEL_CLASS}>
        Folder
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id="new-session-folder"
          ref={folderInputRef}
          type="text"
          value={folder}
          onChange={(event) => onFolderChange(event.target.value)}
          placeholder={exampleProjectPath()}
          className={`${INPUT_CLASS} min-w-0 flex-1`}
        />
        {recentFolders.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 text-xs"
                disabled={busy}
                aria-label="Recent folders"
                data-new-session-recent=""
              >
                <History className="size-3.5" aria-hidden="true" />
                Recent
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-[min(32rem,calc(100vw-2rem))]">
              <DropdownMenuLabel className="text-[11px] text-muted-foreground">Recent folders</DropdownMenuLabel>
              {recentFolders.map((path) => (
                <DropdownMenuItem
                  key={path}
                  className="text-xs"
                  title={path}
                  data-new-session-recent-item={path}
                  onSelect={(): void => onFolderChange(path)}
                >
                  <span className="truncate">{path}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Button type="button" variant="outline" size="sm" className="shrink-0 text-xs" onClick={onBrowse} disabled={busy}>
          <FolderOpen className="size-3.5" aria-hidden="true" />
          Browse...
        </Button>
      </div>
    </div>
  )
}

function ModelField({ agent, modelRaw, modelError, onModelChange }: NewSessionFieldsProps): ReactElement {
  return (
    <div className="space-y-1">
      <Label htmlFor="new-session-model" className={LABEL_CLASS}>
        Model (optional)
      </Label>
      <Input
        id="new-session-model"
        type="text"
        value={modelRaw}
        onChange={(event) => onModelChange(event.target.value)}
        placeholder={agent === 'cursor' ? 'model, e.g. gpt-5' : 'provider/model, e.g. opencode/deepseek-v4.1-flash-free'}
        maxLength={agent === 'cursor' ? MAX_CURSOR_MODEL_LENGTH : MAX_OPENCODE_MODEL_LENGTH}
        aria-invalid={modelError !== null}
        className={INPUT_CLASS}
      />
      {modelError !== null ? (
        <p role="alert" className="text-[11px] text-destructive">
          {modelError}
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          {agent === 'cursor' ? 'Empty uses Cursor\u2019s own default model' : 'Empty uses OpenCode\u2019s own default model'}
        </p>
      )}
    </div>
  )
}
