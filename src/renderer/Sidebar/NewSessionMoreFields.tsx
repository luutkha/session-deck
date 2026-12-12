// D142: the rarely used New session fields (group, status, extra claude args, Remote Control, OpenCode's ask
// permissions), folded under "More options". The closed row says what is set, so nothing hides silently.

import type { ReactElement } from 'react'
import { ChevronRight } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { AgentKind, Group, StatusDef } from '../../shared/types'

/** Internal choice values. The empty string means "no value" in dialog state. */
export const NEW_GROUP_CHOICE = '__new_group__'
export const NO_VALUE_CHOICE = ''
/** Radix Select cannot use an empty string as an item value, so "None" maps to this token. */
const NONE_ITEM_VALUE = '__none__'
const ARGS_HINT_ALLOWED = 'A-Z a-z 0-9 and _ @ = : , . / \\ -'

const LABEL_CLASS = 'text-[11px] text-muted-foreground'
const INPUT_CLASS = 'h-8 text-xs'
const SELECT_CLASS = 'w-full text-xs'

export interface NewSessionMoreFieldsProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly summary: string
  readonly agent: AgentKind
  readonly cliAgent?: string | undefined
  readonly groupChoice: string
  readonly statusChoice: string
  readonly argsRaw: string
  readonly remoteControl: boolean
  readonly askPermissions: boolean
  readonly newGroupName: string
  readonly groups: readonly Group[]
  readonly statuses: readonly StatusDef[]
  readonly onGroupChange: (value: string) => void
  readonly onNewGroupNameChange: (value: string) => void
  readonly onStatusChange: (value: string) => void
  readonly onArgsChange: (value: string) => void
  readonly onRemoteControlChange: (value: boolean) => void
  readonly onAskPermissionsChange: (value: boolean) => void
}

export function NewSessionMoreFields(props: NewSessionMoreFieldsProps): ReactElement {
  const { open, onOpenChange, summary, agent, cliAgent } = props
  // Same rule as before D142: the claude args row shows for every agent except OpenCode, Cursor and an extra CLI.
  const claudeOptions = agent !== 'opencode' && agent !== 'cursor' && cliAgent === undefined
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-md border border-border">
      <CollapsibleTrigger
        variant="row"
        className="gap-2 px-3 py-2 text-xs font-normal"
        data-new-session-more=""
        aria-label="More options"
      >
        <span className="flex min-w-0 items-center gap-2">
          <ChevronRight
            className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
          <span className="shrink-0 font-medium">More options</span>
          {!open ? (
            <span className="min-w-0 truncate text-[11px] text-muted-foreground" data-new-session-more-summary="">
              {summary}
            </span>
          ) : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 border-t border-border px-3 pt-3 pb-3">
        <GroupField {...props} />
        <StatusField {...props} />
        {agent === 'opencode' ? <AskPermissionsField {...props} /> : null}
        {claudeOptions ? <ClaudeOptions {...props} /> : null}
      </CollapsibleContent>
    </Collapsible>
  )
}

function GroupField({ groupChoice, groups, newGroupName, onGroupChange, onNewGroupNameChange }: NewSessionMoreFieldsProps): ReactElement {
  return (
    <>
      <div className="space-y-1">
        <Label htmlFor="new-session-group" className={LABEL_CLASS}>
          Group
        </Label>
        <Select
          value={groupChoice === NO_VALUE_CHOICE ? NONE_ITEM_VALUE : groupChoice}
          onValueChange={(value) => onGroupChange(value === NONE_ITEM_VALUE ? NO_VALUE_CHOICE : value)}
        >
          <SelectTrigger id="new-session-group" size="sm" className={SELECT_CLASS}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={NONE_ITEM_VALUE} className="text-xs">
              No group
            </SelectItem>
            {groups.map((group) => (
              <SelectItem key={group.id} value={group.id} className="text-xs">
                {group.name}
              </SelectItem>
            ))}
            <SelectItem value={NEW_GROUP_CHOICE} className="text-xs">
              New group...
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      {groupChoice === NEW_GROUP_CHOICE ? (
        <div className="space-y-1">
          <Label htmlFor="new-session-new-group" className={LABEL_CLASS}>
            New group name
          </Label>
          <Input
            id="new-session-new-group"
            type="text"
            value={newGroupName}
            onChange={(event) => onNewGroupNameChange(event.target.value)}
            placeholder="Group name"
            maxLength={100}
            className={INPUT_CLASS}
          />
        </div>
      ) : null}
    </>
  )
}

function StatusField({ statusChoice, statuses, onStatusChange }: NewSessionMoreFieldsProps): ReactElement {
  return (
    <div className="space-y-1">
      <Label htmlFor="new-session-status" className={LABEL_CLASS}>
        Status
      </Label>
      <Select
        value={statusChoice === NO_VALUE_CHOICE ? NONE_ITEM_VALUE : statusChoice}
        onValueChange={(value) => onStatusChange(value === NONE_ITEM_VALUE ? NO_VALUE_CHOICE : value)}
      >
        <SelectTrigger id="new-session-status" size="sm" className={SELECT_CLASS}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={NONE_ITEM_VALUE} className="text-xs">
            None
          </SelectItem>
          {statuses.map((status) => (
            <SelectItem key={status.id} value={status.id} className="text-xs">
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: status.color }}
                />
                {status.name}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function AskPermissionsField({ askPermissions, onAskPermissionsChange }: NewSessionMoreFieldsProps): ReactElement {
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id="new-session-opencode-ask"
        checked={askPermissions}
        onCheckedChange={(checked) => onAskPermissionsChange(checked === true)}
        data-opencode-ask-permissions=""
        className="mt-0.5"
      />
      <div className="space-y-0.5">
        <Label htmlFor="new-session-opencode-ask" className="text-xs">
          Ask before running tools (use my own OpenCode permission rules)
        </Label>
        <p className="text-[11px] text-muted-foreground">
          Off: tools run without asking (the default). On: your own OpenCode permission rules apply.
        </p>
      </div>
    </div>
  )
}

function ClaudeOptions({ argsRaw, remoteControl, onArgsChange, onRemoteControlChange }: NewSessionMoreFieldsProps): ReactElement {
  return (
    <div className="space-y-1">
      <Label htmlFor="new-session-args" className={LABEL_CLASS}>
        Extra claude args (optional)
      </Label>
      <Input
        id="new-session-args"
        type="text"
        value={argsRaw}
        onChange={(event) => onArgsChange(event.target.value)}
        placeholder="--model opus"
        className={INPUT_CLASS}
      />
      <p className="text-[11px] text-muted-foreground">
        Space-separated arguments. Allowed characters: {ARGS_HINT_ALLOWED}.
      </p>
      <div className="flex items-start gap-2 pt-1">
        <Checkbox
          id="new-session-remote"
          checked={remoteControl}
          onCheckedChange={(checked) => onRemoteControlChange(checked === true)}
          className="mt-0.5"
        />
        <div className="space-y-0.5">
          <Label htmlFor="new-session-remote" className="text-xs">
            Remote Control
          </Label>
          <p className="text-[11px] text-muted-foreground">
            Use this session from claude.ai/code or the Claude app. It is kept awake while connected.
          </p>
        </div>
      </div>
    </div>
  )
}
