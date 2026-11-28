// Office mode (D102): the template editor inside Settings. A role list on the left (the five shipped roles, then the
// user's adviser roles) and the selected role's template on the right. Built-in roles store an override only for the
// fields that differ from the default; custom roles are edited in place. Pure state lives in officeEditorLogic.ts.

import { useEffect, useState, type ReactElement } from 'react'
import type {
  OfficeRole,
  OfficeSettingsFile,
  OfficeTemplateOverride
} from '../../shared/officeTypes'
import { CUSTOM_ROLES_MAX, isCustomRole } from '../../shared/officeTypes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  EDITOR_ROLE_ORDER,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX,
  addCustomRole,
  customRoleId,
  effectiveTemplate,
  removeCustomRole,
  resetTemplate,
  setTemplateOverride,
  updateCustomRole
} from './officeEditorLogic'

export interface OfficeTemplateEditorProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

export function OfficeTemplateEditor({ settings, onChange }: OfficeTemplateEditorProps): ReactElement {
  const [selectedRole, setSelectedRole] = useState<OfficeRole>('techlead')
  const [newTitle, setNewTitle] = useState<string>('')
  const [confirmRemove, setConfirmRemove] = useState<boolean>(false)

  const customIds = settings.customRoles.map((role) => role.id)
  // A removed role leaves its id selected for one render; fall back to the Tech Lead instead of showing a ghost.
  const selectedExists = !isCustomRole(selectedRole) || customIds.includes(selectedRole)
  useEffect((): void => {
    if (!selectedExists) {
      setSelectedRole('techlead')
      setConfirmRemove(false)
    }
  }, [selectedExists])

  const role: OfficeRole = selectedExists ? selectedRole : 'techlead'
  const roleIds: readonly OfficeRole[] = [...EDITOR_ROLE_ORDER, ...customIds]
  const template = effectiveTemplate(settings, role)
  // Custom roles are edited from their stored text, not from the resolved template: a blank field must stay blank here
  // (main would reject it) instead of jumping to the generic fallback while the person is still typing.
  const customRole = isCustomRole(role) ? settings.customRoles.find((item) => item.id === role) : undefined
  const titleValue = customRole?.title ?? template.title
  const summaryValue = customRole?.summary ?? template.summary
  const hubFolderValue = customRole?.hubFolder ?? template.hubFolder
  const promptValue = customRole?.systemPrompt ?? template.systemPrompt
  const mayAsk = customRole?.mayAsk ?? template.mayAsk
  const builtinRole = isCustomRole(role) ? null : role
  const overridden = builtinRole !== null && settings.templates[builtinRole] !== undefined
  const canAdd = newTitle.trim().length > 0 && settings.customRoles.length < CUSTOM_ROLES_MAX

  function chooseRole(next: OfficeRole): void {
    setSelectedRole(next)
    setConfirmRemove(false)
  }

  function patchTemplate(patch: OfficeTemplateOverride): void {
    if (isCustomRole(role)) {
      onChange(updateCustomRole(settings, role, patch))
    } else {
      onChange(setTemplateOverride(settings, role, patch))
    }
  }

  function addRole(): void {
    if (!canAdd) return
    const id = customRoleId(newTitle, customIds)
    onChange(addCustomRole(settings, newTitle))
    setNewTitle('')
    chooseRole(id)
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      <div className="flex min-w-0 shrink-0 flex-col gap-0.5 sm:w-44">
        <div className="flex flex-col gap-0.5">
          {roleIds.map((item): ReactElement => {
            const storedTitle = isCustomRole(item)
              ? settings.customRoles.find((current) => current.id === item)?.title.trim()
              : undefined
            const itemTitle = isCustomRole(item)
              ? storedTitle !== undefined && storedTitle.length > 0
                ? storedTitle
                : 'Untitled adviser'
              : effectiveTemplate(settings, item).title
            const selected = item === role
            return (
              <button
                key={item}
                type="button"
                aria-pressed={selected}
                data-office-role-item={item}
                onClick={(): void => chooseRole(item)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  selected ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                )}
              >
                <span className="min-w-0 flex-1 truncate">{itemTitle}</span>
                {isCustomRole(item) ? (
                  <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px] text-muted-foreground">
                    Adviser
                  </Badge>
                ) : null}
              </button>
            )
          })}
        </div>

        <div className="mt-2 flex flex-col gap-1.5 border-t border-border/60 pt-2">
          <Input
            type="text"
            value={newTitle}
            onChange={(event): void => setNewTitle(event.target.value)}
            onKeyDown={(event): void => {
              if (event.key === 'Enter') {
                event.preventDefault()
                addRole()
              }
            }}
            placeholder="New adviser title"
            aria-label="New adviser title"
            data-office-add-role-title=""
            className="h-7 text-[11px]"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!canAdd}
            data-office-add-role=""
            onClick={addRole}
          >
            + Add role
          </Button>
          {settings.customRoles.length >= CUSTOM_ROLES_MAX ? (
            <p className="text-[10px] text-muted-foreground">At most {String(CUSTOM_ROLES_MAX)} custom roles.</p>
          ) : null}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3 border-t border-border/60 pt-3 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-[12px] font-semibold tracking-tight">
            {customRole !== undefined ? customRole.title.trim() || 'Untitled adviser' : template.title}
          </h4>
          {isCustomRole(role) ? (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px] text-muted-foreground">
              Adviser
            </Badge>
          ) : null}
          <span className="ml-auto flex items-center gap-2">
            {overridden ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-office-reset-template=""
                onClick={(): void => {
                  if (builtinRole !== null) onChange(resetTemplate(settings, builtinRole))
                }}
              >
                Reset to default
              </Button>
            ) : null}
            {isCustomRole(role) ? (
              confirmRemove ? (
                <>
                  <span className="text-[11px] text-muted-foreground">Remove this adviser?</span>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    data-office-remove-role=""
                    onClick={(): void => {
                      onChange(removeCustomRole(settings, role))
                      chooseRole('techlead')
                    }}
                  >
                    Remove
                  </Button>
                  <Button type="button" variant="ghost" size="xs" onClick={(): void => setConfirmRemove(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-office-remove-role=""
                  onClick={(): void => setConfirmRemove(true)}
                >
                  Remove role
                </Button>
              )
            ) : null}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="office-role-title-input" className="text-[12px] font-medium">
              Title
            </Label>
            <Input
              id="office-role-title-input"
              type="text"
              value={titleValue}
              onChange={(event): void => patchTemplate({ title: event.target.value })}
              placeholder="e.g. Security Adviser"
              aria-label="Role title"
              data-office-role-title=""
              className="h-8 text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="office-role-hub" className="text-[12px] font-medium">
              Knowledge hub folder
            </Label>
            <Input
              id="office-role-hub"
              type="text"
              value={hubFolderValue}
              onChange={(event): void => patchTemplate({ hubFolder: event.target.value })}
              placeholder="role folder"
              aria-label="Knowledge hub folder"
              className="h-8 font-mono text-xs"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="office-role-summary" className="text-[12px] font-medium">
            Summary
          </Label>
          <Input
            id="office-role-summary"
            type="text"
            value={summaryValue}
            onChange={(event): void => patchTemplate({ summary: event.target.value })}
            placeholder="One line: what this role owns."
            aria-label="Role summary"
            className="h-8 text-xs"
          />
          <p className="text-right text-[10px] text-muted-foreground">
            {String(summaryValue.length)} / {String(TEMPLATE_SUMMARY_MAX)}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium">May ask</span>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {roleIds
              .filter((asked) => asked !== role)
              .map((asked): ReactElement => {
                const id = `office-ask-${role}-${asked}`
                return (
                  <span key={asked} className="flex items-center gap-1.5">
                    <Checkbox
                      id={id}
                      checked={mayAsk.includes(asked)}
                      onCheckedChange={(checked): void => {
                        patchTemplate({
                          mayAsk:
                            checked === true
                              ? [...mayAsk, asked]
                              : mayAsk.filter((current) => current !== asked)
                        })
                      }}
                    />
                    <Label htmlFor={id} className="text-[11px] font-normal text-muted-foreground">
                      {effectiveTemplate(settings, asked).title}
                    </Label>
                  </span>
                )
              })}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="office-role-prompt" className="text-[12px] font-medium">
            Job description
          </Label>
          <Textarea
            id="office-role-prompt"
            variant="code"
            value={promptValue}
            onChange={(event): void => patchTemplate({ systemPrompt: event.target.value })}
            aria-label="Job description"
            data-office-role-prompt=""
            spellCheck={false}
            className="min-h-[220px] resize-y text-[11px] leading-relaxed"
          />
          <p className="text-[10px] text-muted-foreground">
            <code className="font-mono text-foreground">{'{{HUB}}'}</code> is replaced with the role&apos;s knowledge hub path.
            {promptValue.length > TEMPLATE_PROMPT_MAX
              ? ` ${String(promptValue.length)} / ${String(TEMPLATE_PROMPT_MAX)}`
              : ''}
          </p>
        </div>

        <p className="text-[10px] text-muted-foreground">
          Titles use {String(TEMPLATE_TITLE_MAX)} characters or fewer; job descriptions {String(TEMPLATE_PROMPT_MAX)} or fewer.
        </p>
      </div>
    </div>
  )
}
