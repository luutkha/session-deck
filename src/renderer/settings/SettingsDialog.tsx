import { useState, type ReactElement } from 'react'
import { Bot, Plug, Search, X, Gauge, GitBranch, Keyboard, Settings2, Stethoscope, Tags, TerminalSquare, Volume2, Wand2, Zap } from 'lucide-react'
import type { AppSettings, StatusDef } from '../../shared/types'
import type { SessionActions } from '../state/useSessionStore'
import { cn } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Input } from '@/components/ui/input'
import { SettingsSearchResults } from './SettingsSearchResults'
import { GeneralSection } from './GeneralSection'
import { AgentsSection } from './AgentsSection'
import { McpSection } from './McpSection'
import { SoundSection } from './SoundSection'
import { ReminderBlock } from './ReminderBlock'
import { AutomationSection } from './AutomationSection'
import { QuotaSection } from './QuotaSection'
import { StatusesSection } from './StatusesSection'
import { DiagnosticsSection } from './DiagnosticsSection'
import { CodeSection } from './CodeSection'
import { TerminalSection } from './TerminalSection'
import { ShortcutsSection } from './ShortcutsSection'
import { QuickPromptsSection } from './QuickPromptsSection'

export type SettingsSection = 'general' | 'agents' | 'mcp' | 'code' | 'terminal' | 'shortcuts' | 'quickPrompts' | 'sound' | 'automation' | 'quota' | 'statuses' | 'diagnostics'

export type SettingsActions = Pick<
  SessionActions,
  'upsertStatus' | 'removeStatus' | 'reorderStatuses' | 'updateSettings' | 'pickFolder'
>

export interface SettingsDialogProps {
  readonly section: SettingsSection
  readonly onSectionChange: (section: SettingsSection) => void
  readonly settings: AppSettings
  readonly statuses: readonly StatusDef[]
  readonly actions: SettingsActions
  readonly onClose: () => void
}

interface SettingsNavItemProps {
  readonly label: string
  readonly icon: ReactElement
  readonly active: boolean
  /** D142: while searching, true/false = the section has / has no match; undefined = not searching. */
  readonly matched?: boolean
  readonly onClick: () => void
}

function SettingsNavItem({ label, icon, active, matched, onClick }: SettingsNavItemProps): ReactElement {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      data-settings-nav-matched={matched === undefined ? undefined : String(matched)}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
        active
          ? 'bg-accent text-accent-foreground'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
        matched === false && 'opacity-40'
      )}
    >
      {icon}
      {label}
    </button>
  )
}

const NAV_ITEMS: readonly {
  readonly id: SettingsSection
  readonly label: string
  readonly icon: ReactElement
}[] = [
  { id: 'general', label: 'General', icon: <Settings2 className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'agents', label: 'Agents', icon: <Bot className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'mcp', label: 'MCP', icon: <Plug className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'code', label: 'Code', icon: <GitBranch className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'terminal', label: 'Terminal', icon: <TerminalSquare className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'shortcuts', label: 'Shortcuts', icon: <Keyboard className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'quickPrompts', label: 'Quick prompts', icon: <Zap className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'sound', label: 'Sound', icon: <Volume2 className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'automation', label: 'Automation', icon: <Wand2 className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'quota', label: 'Quota', icon: <Gauge className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'statuses', label: 'Statuses', icon: <Tags className="size-4 shrink-0" aria-hidden="true" /> },
  { id: 'diagnostics', label: 'Diagnostics', icon: <Stethoscope className="size-4 shrink-0" aria-hidden="true" /> }
]

function SettingsPane({
  section,
  settings,
  statuses,
  actions
}: {
  readonly section: SettingsSection
  readonly settings: AppSettings
  readonly statuses: readonly StatusDef[]
  readonly actions: SettingsActions
}): ReactElement {
  switch (section) {
    case 'general':
      return <GeneralSection settings={settings} actions={actions} />
    case 'agents':
      return <AgentsSection settings={settings} actions={actions} />
    case 'mcp':
      return <McpSection settings={settings} actions={actions} />
    case 'code':
      return <CodeSection settings={settings} actions={actions} />
    case 'terminal':
      return <TerminalSection />
    case 'shortcuts':
      return <ShortcutsSection />
    case 'quickPrompts':
      return <QuickPromptsSection />
    case 'sound':
      return (
        <>
          <SoundSection />
          <Separator />
          <ReminderBlock
            settings={settings.reminder}
            onPatch={async (patch): Promise<void> => {
              await actions.updateSettings(patch)
            }}
          />
        </>
      )
    case 'automation':
      return <AutomationSection settings={settings} statuses={statuses} actions={actions} />
    case 'quota':
      return <QuotaSection settings={settings} actions={actions} />
    case 'statuses':
      return <StatusesSection statuses={statuses} actions={actions} />
    case 'diagnostics':
      return <DiagnosticsSection />
  }
}

export function SettingsDialog({
  section,
  onSectionChange,
  settings,
  statuses,
  actions,
  onClose
}: SettingsDialogProps): ReactElement {
  // D142: a filter across every section. Empty = the normal one-section view.
  const [query, setQuery] = useState('')
  const [matched, setMatched] = useState<readonly SettingsSection[]>([])
  const searching = query.trim().length > 0
  const openSection = (id: SettingsSection): void => {
    setQuery('')
    onSectionChange(id)
  }
  return (
    <Dialog
      open
      onOpenChange={(open: boolean): void => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        // D142: Esc clears the search first (Radix sees Escape before the input does); a second Esc closes.
        onEscapeKeyDown={(event): void => {
          if (query.length > 0) {
            event.preventDefault()
            setQuery('')
          }
        }}
        className="h-[640px] max-h-[calc(100vh-2rem)] max-w-xl grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="flex-row items-center justify-between gap-4 space-y-0 border-b border-border/50 px-6 pt-5 pb-4 pr-12">
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-sm">Settings</DialogTitle>
            <DialogDescription className="text-xs">
              Agents, MCP, Code, notifications, automation, quota and statuses.
            </DialogDescription>
          </div>
          <div className="relative w-56 shrink-0">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              value={query}
              onChange={(event): void => setQuery(event.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              data-settings-search=""
              className="h-8 pr-7 pl-7 text-xs"
            />
            {query.length > 0 ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={(): void => setQuery('')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </DialogHeader>
        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="Settings sections"
            className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-border/50 p-2"
          >
            {NAV_ITEMS.map((item) => (
              <SettingsNavItem
                key={item.id}
                label={item.label}
                icon={item.icon}
                active={!searching && section === item.id}
                {...(searching ? { matched: matched.includes(item.id) } : {})}
                onClick={(): void => openSection(item.id)}
              />
            ))}
          </nav>
          <ScrollArea className="min-h-0 flex-1" viewportClassName="pr-2">
            <div className="flex flex-col gap-4 px-6 py-5">
              {searching ? (
                <SettingsSearchResults
                  query={query}
                  sections={NAV_ITEMS}
                  nameOnly={['diagnostics']}
                  renderSection={(id): ReactElement => (
                    <SettingsPane section={id} settings={settings} statuses={statuses} actions={actions} />
                  )}
                  onOpenSection={openSection}
                  onMatchesChange={(ids): void =>
                    setMatched((previous) => (previous.join() === ids.join() ? previous : ids))}
                />
              ) : (
                <SettingsPane section={section} settings={settings} statuses={statuses} actions={actions} />
              )}
            </div>
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  )
}
