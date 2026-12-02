// Office mode (D103): the Team section of the Office setup screen. One card per role, a switch for the optional built-in
// advisers (BA, SA, DBA, Tester), template dialogs, "Add adviser" with the ready-made presets, and the Developer settings
// in the same dialog style. Every handler edits the DRAFT that OfficeSetup saves in one go; nothing is saved here.

import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Pencil, PiggyBank, Plus, Sparkles, UserPlus, Users } from 'lucide-react'
import type { OfficeDeveloperAgent, OfficeRole, OfficeSettingsFile } from '../../shared/officeTypes'
import { CUSTOM_ROLES_MAX, OFFICE_DEVELOPER_AGENTS, isCustomRole } from '../../shared/officeTypes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { OfficeTemplateEditor } from './OfficeTemplateEditor'
import {
  DEV_INSTRUCTIONS_MAX,
  OFFICE_AGENT_LABELS,
  ROLE_PRESETS,
  addCustomRole,
  addRolePreset,
  applyEconomyPreset,
  customRoleId,
  developerAgent,
  developerModelHint,
  developerModelPlaceholder,
  removeCustomRole,
  roleCards,
  setDeveloperAgent,
  toggleAdviser,
  type OfficeRoleCardKind
} from './officeEditorLogic'
import { developerAgentBadgeLabel } from './officeLogic'

export interface OfficeRoleCardsProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

/** The kind badge of a card: the Tech Lead, an adviser, the person's own adviser, or the Developer. */
const KIND_LABEL: Readonly<Record<OfficeRoleCardKind, string>> = {
  fixed: 'Lead',
  optional: 'Adviser',
  custom: 'Custom',
  developer: 'Developer'
}

/** One line under the role title explaining its switch or its fixed state. */
const KIND_NOTE: Readonly<Record<OfficeRoleCardKind, string>> = {
  fixed: 'Always on',
  optional: '',
  custom: 'Adviser, always available',
  developer: 'One per task, own worktree'
}

export function OfficeRoleCards({ settings, onChange }: OfficeRoleCardsProps): ReactElement {
  const cards = roleCards(settings)
  const customIds = settings.customRoles.map((role) => role.id)
  const atLimit = settings.customRoles.length >= CUSTOM_ROLES_MAX
  // D106: the Developer settings' agent; absent in older settings reads as Claude.
  const agent = developerAgent(settings)

  // The template dialog edits one role; the Developer card opens its own settings dialog instead.
  const [editing, setEditing] = useState<OfficeRole | null>(null)
  const [developerOpen, setDeveloperOpen] = useState<boolean>(false)
  // "Blank adviser" asks for a title before the role exists (an id needs a title).
  const [blankOpen, setBlankOpen] = useState<boolean>(false)
  const [blankTitle, setBlankTitle] = useState<string>('')
  // D120: Economy changes several templates at once, so it asks first.
  const [economyOpen, setEconomyOpen] = useState<boolean>(false)

  // A role removed from another window (a push) leaves its id selected for one render; close instead of showing a ghost.
  const editingExists = editing === null || !isCustomRole(editing) || customIds.includes(editing)
  useEffect((): void => {
    if (!editingExists) setEditing(null)
  }, [editingExists])

  const editingCard = editing === null ? undefined : cards.find((card) => card.role === editing)
  const editingTitle =
    editingCard === undefined
      ? 'Role template'
      : editingCard.kind === 'developer'
        ? 'Developer settings'
        : `${editingCard.title} template`

  function addPreset(presetId: string): void {
    const preset = ROLE_PRESETS.find((item) => item.id === presetId)
    if (preset === undefined || atLimit) return
    onChange(addRolePreset(settings, presetId))
    // Open the new adviser so its job description can be read and adjusted right away.
    setEditing(customRoleId(preset.title, customIds))
  }

  function submitBlank(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const title = blankTitle.trim()
    if (title.length === 0 || atLimit) return
    const id = customRoleId(title, customIds)
    onChange(addCustomRole(settings, title))
    setBlankTitle('')
    setBlankOpen(false)
    setEditing(id)
  }

  return (
    <section
      data-office-team=""
      aria-labelledby="office-team-title"
      className="rounded-xl border border-border bg-card/20"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <Users className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 id="office-team-title" className="text-[13px] font-semibold tracking-tight">
          Team
        </h2>
        <Badge
          variant="secondary"
          className="h-4 min-w-[1rem] rounded-full px-1 text-[10px] font-medium leading-none text-muted-foreground/70"
        >
          {cards.length}
        </Badge>
        <span className="text-[11px] text-muted-foreground">
          Built-in advisers can be switched off; edit any template or add your own adviser.
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto shrink-0"
          data-office-economy=""
          title="Put PM on haiku and BA, SA and DBA on sonnet, all with low effort"
          onClick={(): void => setEconomyOpen(true)}
        >
          <PiggyBank aria-hidden="true" />
          Economy
        </Button>
      </div>

      <ul className="grid gap-2 p-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card): ReactElement => {
          const toggleId = `office-role-toggle-${card.role}`
          return (
            <li
              key={card.role}
              data-office-role-card={card.role}
              // D102's selector, kept so the older Office e2e can still find a role by id.
              data-office-role-item={card.role}
              className="flex flex-col gap-2 rounded-lg border border-border bg-card/40 p-2.5"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium tracking-tight">
                    {card.title}
                  </span>
                  {card.overridden ? (
                    <Badge
                      variant="outline"
                      className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                    >
                      Edited
                    </Badge>
                  ) : null}
                  {developerAgentBadgeLabel(card.agent) !== null ? (
                    <Badge
                      variant="outline"
                      data-office-role-agent-badge={card.role}
                      className="h-4 shrink-0 px-1 text-[9px] font-medium leading-none text-muted-foreground"
                    >
                      {developerAgentBadgeLabel(card.agent)}
                    </Badge>
                  ) : null}
                </span>
                <Badge
                  variant="outline"
                  className="w-fit px-1.5 py-0 text-[10px] font-medium leading-4 text-muted-foreground"
                >
                  {KIND_LABEL[card.kind]}
                </Badge>
              </div>

              <p className="text-[11px] leading-snug text-muted-foreground">{card.summary}</p>
              {card.role === 'developer' ? (
                <p className="truncate text-[10px] text-muted-foreground/70" title={settings.developer.model}>
                  {settings.developer.model.length > 0
                    ? `Model: ${settings.developer.model}`
                    : 'Model: the Office model'}
                </p>
              ) : null}

              <div className="mt-auto flex flex-wrap items-center gap-2 pt-0.5">
                {card.kind === 'optional' ? (
                  <span className="flex items-center gap-1.5">
                    <Switch
                      id={toggleId}
                      checked={card.enabled}
                      aria-label={`${card.title} adviser`}
                      data-office-role-toggle={card.role}
                      onCheckedChange={(checked): void => {
                        if (card.role === 'ba' || card.role === 'sa' || card.role === 'dba' || card.role === 'tester') {
                          onChange(toggleAdviser(settings, card.role, checked === true))
                        }
                      }}
                    />
                    <Label htmlFor={toggleId} className="text-[11px] font-normal text-muted-foreground">
                      {card.enabled ? 'On' : 'Off'}
                    </Label>
                  </span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">{KIND_NOTE[card.kind]}</span>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="ml-auto shrink-0"
                  aria-label={`Edit ${card.title}`}
                  data-office-role-edit={card.role}
                  onClick={(): void => {
                    if (card.kind === 'developer') {
                      setDeveloperOpen(true)
                    } else {
                      setEditing(card.role)
                    }
                  }}
                >
                  <Pencil className="size-3" aria-hidden="true" />
                  Edit
                </Button>
              </div>
            </li>
          )
        })}

        <li className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm" data-office-add-adviser="" disabled={atLimit}>
                <UserPlus className="size-3.5" aria-hidden="true" />
                Add adviser
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem
                data-office-add-adviser-blank=""
                onSelect={(): void => {
                  setBlankTitle('')
                  setBlankOpen(true)
                }}
              >
                <Plus aria-hidden="true" />
                Blank adviser
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Ready-made advisers</DropdownMenuLabel>
              {ROLE_PRESETS.map((preset): ReactElement => (
                <DropdownMenuItem
                  key={preset.id}
                  data-office-add-preset={preset.id}
                  onSelect={(): void => addPreset(preset.id)}
                >
                  <Sparkles aria-hidden="true" />
                  {preset.title}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <p className="text-center text-[10px] text-muted-foreground">
            {atLimit
              ? `At most ${String(CUSTOM_ROLES_MAX)} custom advisers.`
              : 'Custom advisers answer questions; they never do tasks.'}
          </p>
        </li>
      </ul>

      <Dialog
        open={editing !== null}
        onOpenChange={(open): void => {
          if (!open) setEditing(null)
        }}
      >
        <DialogContent
          data-office-role-dialog=""
          className="max-h-[86vh] overflow-y-auto scrollbar-sleek sm:max-w-3xl"
        >
          <DialogHeader className="pr-8">
            <DialogTitle className="truncate">{editingTitle}</DialogTitle>
            <DialogDescription>
              The template this role&apos;s session starts with. Built-in roles keep only what you change.
            </DialogDescription>
          </DialogHeader>
          {editing !== null ? (
            <OfficeTemplateEditor
              key={editing}
              settings={settings}
              role={editing}
              onChange={onChange}
              onRemove={(role): void => {
                onChange(removeCustomRole(settings, role))
                setEditing(null)
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={developerOpen} onOpenChange={setDeveloperOpen}>
        <DialogContent data-office-dev-dialog="" className="max-h-[86vh] overflow-y-auto scrollbar-sleek sm:max-w-lg">
          <DialogHeader className="pr-8">
            <DialogTitle>Developer settings</DialogTitle>
            <DialogDescription>
              The agent, model and extra instructions every developer starts with. A developer keeps its agent and can
              override the model in its own settings.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-setup-dev-agent" className="text-[13px] font-medium text-foreground">
                Agent
              </Label>
              <Select
                value={agent}
                onValueChange={(value: string): void =>
                  onChange(setDeveloperAgent(settings, value as OfficeDeveloperAgent))
                }
              >
                <SelectTrigger
                  id="office-setup-dev-agent"
                  size="sm"
                  data-office-dev-agent=""
                  aria-label="Developer agent"
                  className="h-8 w-44 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {OFFICE_DEVELOPER_AGENTS.map((choice): ReactElement => (
                    <SelectItem key={choice} value={choice} className="text-xs">
                      {OFFICE_AGENT_LABELS[choice]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                New developers start on this agent. A developer keeps the agent it was created with.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="office-setup-dev-model" className="text-[13px] font-medium text-foreground">
                {agent === 'claude' ? 'Claude model (optional)' : 'Model (optional)'}
              </Label>
              <Input
                id="office-setup-dev-model"
                type="text"
                data-office-dev-model=""
                value={settings.developer.model}
                onChange={(event): void =>
                  onChange({ ...settings, developer: { ...settings.developer, model: event.target.value } })
                }
                placeholder={developerModelPlaceholder(agent)}
                aria-label="Developer model"
                className="h-8 text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                {developerModelHint(agent)}
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="office-setup-dev-instructions" className="text-[13px] font-medium text-foreground">
                Extra instructions
              </Label>
              <Textarea
                id="office-setup-dev-instructions"
                data-office-dev-instructions=""
                value={settings.developer.extraInstructions}
                onChange={(event): void =>
                  onChange({
                    ...settings,
                    developer: { ...settings.developer, extraInstructions: event.target.value }
                  })
                }
                placeholder="Anything every developer must know or do."
                aria-label="Developer extra instructions"
                spellCheck={false}
                className="min-h-40 text-xs"
              />
              <p className="text-right text-[10px] text-muted-foreground">
                {String(settings.developer.extraInstructions.length)} / {String(DEV_INSTRUCTIONS_MAX)}
              </p>
            </div>

            <p className="text-[11px] text-muted-foreground">
              Each developer gets its own new git worktree of the task&apos;s repo. Changes are saved with the rest of
              the setup.
            </p>

            <DialogFooter>
              <Button type="button" size="sm" onClick={(): void => setDeveloperOpen(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={economyOpen} onOpenChange={setEconomyOpen}>
        <DialogContent data-office-economy-dialog="" className="sm:max-w-md">
          <DialogHeader className="pr-8">
            <DialogTitle>Use the cheaper models?</DialogTitle>
            <DialogDescription>
              PM moves to haiku and BA, SA and DBA to sonnet, all with low effort. Advisers on another agent are left
              as they are. Nothing is saved until you press Save changes.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={(): void => setEconomyOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              data-office-economy-apply=""
              onClick={(): void => {
                onChange(applyEconomyPreset(settings))
                setEconomyOpen(false)
              }}
            >
              Use Economy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={blankOpen} onOpenChange={setBlankOpen}>
        <DialogContent data-office-blank-adviser="" className="sm:max-w-md">
          <DialogHeader className="pr-8">
            <DialogTitle>New adviser</DialogTitle>
            <DialogDescription>
              A title is enough to start; the job description can be written in the next step.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event): void => submitBlank(event)}
            className="flex flex-col gap-3"
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor="office-new-adviser-title" className="text-[12px] font-medium">
                Title
              </Label>
              <Input
                id="office-new-adviser-title"
                type="text"
                value={blankTitle}
                onChange={(event): void => setBlankTitle(event.target.value)}
                placeholder="e.g. Security Engineer"
                aria-label="Adviser title"
                autoFocus
                className="h-8 text-xs"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={(): void => setBlankOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={blankTitle.trim().length === 0 || atLimit}>
                Add adviser
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  )
}
