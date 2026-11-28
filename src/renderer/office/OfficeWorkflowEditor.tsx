// Office mode (D102, D103): the routing hints of the workflow, used by OfficePipeline. One field per active adviser: the
// words that suggest it to the Tech Lead's topic routing. Editing returns a whole new settings file for the draft.

import { useEffect, useState, type ReactElement } from 'react'
import type { OfficeAdvisorRole, OfficeSettingsFile } from '../../shared/officeTypes'
import { activeAdvisorRoles } from '../../shared/officeWorkflow'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { effectiveTemplate, setRoutingKeywords } from './officeEditorLogic'

export interface OfficeRoutingHintsProps {
  readonly settings: OfficeSettingsFile
  readonly onChange: (next: OfficeSettingsFile) => void
}

interface RoutingRowProps {
  readonly role: OfficeAdvisorRole
  readonly title: string
  readonly keywords: readonly string[]
  readonly onCommit: (text: string) => void
}

/**
 * One routing keywords field. The stored rule is normalised (trimmed, lowercased, deduped), which would eat the comma a
 * person is typing mid-word; while the field has focus it shows the raw text, and on blur it shows the stored rule.
 */
function RoutingRow({ role, title, keywords, onCommit }: RoutingRowProps): ReactElement {
  const [text, setText] = useState<string>(keywords.join(', '))
  const [editing, setEditing] = useState<boolean>(false)

  useEffect((): void => {
    if (!editing) setText(keywords.join(', '))
  }, [editing, keywords])

  return (
    <div className="grid items-center gap-2 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
      <Label htmlFor={`office-routing-${role}`} className="text-[11px] font-normal text-muted-foreground">
        {title}
      </Label>
      <Input
        id={`office-routing-${role}`}
        type="text"
        value={text}
        data-office-routing={role}
        aria-label={`${title} routing keywords`}
        placeholder="comma separated keywords"
        className="h-7 text-[11px]"
        onFocus={(): void => setEditing(true)}
        onBlur={(): void => setEditing(false)}
        onChange={(event): void => {
          setText(event.target.value)
          onCommit(event.target.value)
        }}
      />
    </div>
  )
}

export function OfficeRoutingHints({ settings, onChange }: OfficeRoutingHintsProps): ReactElement {
  // The Tech Lead is the one asking, so it never gets a routing rule of its own.
  const active = activeAdvisorRoles(settings).filter((role) => role !== 'techlead')

  return (
    <section data-office-routing-hints="" aria-labelledby="office-routing-title" className="flex flex-col gap-2">
      <div>
        <h3 id="office-routing-title" className="text-[12px] font-semibold tracking-tight">
          Routing hints
        </h3>
        <p className="text-[10px] text-muted-foreground">
          Words that suggest this adviser to the Tech Lead.
        </p>
      </div>
      {active.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground/60">
          No adviser is active, so every question goes to the Tech Lead.
        </p>
      ) : (
        <div className="grid gap-x-4 gap-y-1.5 xl:grid-cols-2">
          {active.map((role): ReactElement => (
            <RoutingRow
              key={role}
              role={role}
              title={effectiveTemplate(settings, role).title}
              keywords={settings.workflow.routing.find((rule) => rule.role === role)?.keywords ?? []}
              onCommit={(text): void => onChange(setRoutingKeywords(settings, role, text))}
            />
          ))}
        </div>
      )}
    </section>
  )
}
