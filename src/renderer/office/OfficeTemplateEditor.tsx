// Office mode (D102, D103): the template editor inside the Team card dialog. It edits ONE role: a built-in role stores
// an override only for the fields that differ from the default ("Reset to default" drops it), a custom adviser is edited
// in place and can be removed. The role grid and the dialogs live in OfficeRoleCards; pure state in officeEditorLogic.

import { useEffect, useState, type ReactElement } from 'react'
import type { CustomOfficeRole, OfficeRole, OfficeSettingsFile, OfficeTemplateOverride } from '../../shared/officeTypes'
import { OFFICE_DEVELOPER_AGENTS, OFFICE_EFFORTS, isCustomRole } from '../../shared/officeTypes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  DEFAULT_ADVISOR_AGENT,
  EDITOR_ROLE_ORDER,
  OFFICE_AGENT_LABELS,
  OFFICE_EFFORT_LABELS,
  TEMPLATE_PROMPT_MAX,
  TEMPLATE_SUMMARY_MAX,
  TEMPLATE_TITLE_MAX,
  advisorAgent,
  advisorEffort,
  advisorModel,
  advisorModelProblem,
  developerModelHint,
  developerModelPlaceholder,
  effectiveTemplate,
  resetTemplate,
  setAdvisorAgent,
  setAdvisorEffort,
  setAdvisorModel,
  setTemplateOverride,
  updateCustomRole
} from './officeEditorLogic'

export interface OfficeTemplateEditorProps {
  readonly settings: OfficeSettingsFile
  readonly role: OfficeRole
  readonly onChange: (next: OfficeSettingsFile) => void
  /** Called after "Remove role" was confirmed for a custom adviser; the parent closes the dialog. */
  readonly onRemove: (role: CustomOfficeRole) => void
}

/** D120: the effort select needs a value for "default": Radix cannot hold '' as an item value. */
const EFFORT_DEFAULT = '__default-effort__'

export function OfficeTemplateEditor({ settings, role, onChange, onRemove }: OfficeTemplateEditorProps): ReactElement {
  const [confirmRemove, setConfirmRemove] = useState<boolean>(false)
  // A dialog reused for another role must not carry the previous role's pending "Remove?" question.
  useEffect((): void => setConfirmRemove(false), [role])

  const customIds = settings.customRoles.map((item) => item.id)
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
  // D108: advisers pick their agent and model here; the Developer template has its own settings dialog.
  const adviser = role === 'developer' ? null : role
  const agentValue = adviser === null ? DEFAULT_ADVISOR_AGENT : advisorAgent(settings, adviser)
  const modelValue = adviser === null ? '' : advisorModel(settings, adviser)
  const modelProblem = adviser === null ? null : advisorModelProblem(modelValue, agentValue)
  // D120: the effort next to the agent and the model; '' = the agent's default.
  const effortValue = adviser === null ? '' : advisorEffort(settings, adviser)

  function patchTemplate(patch: OfficeTemplateOverride): void {
    if (isCustomRole(role)) {
      onChange(updateCustomRole(settings, role, patch))
    } else {
      onChange(setTemplateOverride(settings, role, patch))
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="px-1.5 py-0 text-[10px] text-muted-foreground">
          {isCustomRole(role) ? 'Custom adviser' : role === 'developer' ? 'Built in' : 'Built-in adviser'}
        </Badge>
        {overridden ? (
          <span className="text-[11px] text-muted-foreground">Edited</span>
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
                    // The parent applies the removal with the whole new settings file, then closes this dialog.
                    onRemove(role)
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

      {adviser !== null ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="office-role-agent" className="text-[12px] font-medium">
              Agent
            </Label>
            <Select
              value={agentValue}
              onValueChange={(value: string): void => {
                const picked = OFFICE_DEVELOPER_AGENTS.find((choice) => choice === value)
                if (adviser !== null && picked !== undefined) onChange(setAdvisorAgent(settings, adviser, picked))
              }}
            >
              <SelectTrigger
                id="office-role-agent"
                size="sm"
                data-office-role-agent=""
                aria-label="Adviser agent"
                className="h-8 w-full text-xs"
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
            <p className="text-[10px] text-muted-foreground">
              Changing the agent gives this adviser a new session on its next start; its knowledge hub stays.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="office-role-model" className="text-[12px] font-medium">
              Model (optional)
            </Label>
            <Input
              id="office-role-model"
              type="text"
              value={modelValue}
              onChange={(event): void => {
                if (adviser !== null) onChange(setAdvisorModel(settings, adviser, event.target.value))
              }}
              placeholder={developerModelPlaceholder(agentValue)}
              aria-label="Adviser model"
              data-office-role-model=""
              className="h-8 text-xs"
            />
            <p className="text-[10px] text-muted-foreground">{developerModelHint(agentValue)}</p>
            {modelProblem !== null ? (
              <p role="alert" className="text-[10px] text-destructive">
                {modelProblem}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="office-role-effort" className="text-[12px] font-medium">
              Effort
            </Label>
            <Select
              value={effortValue === '' ? EFFORT_DEFAULT : effortValue}
              onValueChange={(value: string): void => {
                const picked = value === EFFORT_DEFAULT ? '' : OFFICE_EFFORTS.find((effort) => effort === value)
                if (adviser !== null && picked !== undefined) onChange(setAdvisorEffort(settings, adviser, picked))
              }}
            >
              <SelectTrigger
                id="office-role-effort"
                size="sm"
                data-office-role-effort=""
                aria-label="Adviser effort"
                className="h-8 w-full text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {OFFICE_EFFORTS.map((effort): ReactElement => {
                  const value = effort === '' ? EFFORT_DEFAULT : effort
                  return (
                    <SelectItem key={value} value={value} className="text-xs">
                      {OFFICE_EFFORT_LABELS[effort]}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
            <p className="text-[10px] text-muted-foreground">Claude only.</p>
          </div>
        </div>
      ) : null}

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
          className="min-h-[320px] resize-y text-[11px] leading-relaxed"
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
  )
}
