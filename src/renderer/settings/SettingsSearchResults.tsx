// D142: Settings search results. Every section is rendered under its own heading and settingsSearch.ts hides the rows
// that do not match; a section with nothing left disappears. Diagnostics runs checks when it mounts, so it is only
// offered by name ("Open Diagnostics") instead of being rendered here.
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronRight } from 'lucide-react'
import { applyRowFilter, queryWords, sectionMatches } from './settingsSearch'

export interface SearchableSection<Id extends string> {
  readonly id: Id
  readonly label: string
}

export interface SettingsSearchResultsProps<Id extends string> {
  readonly query: string
  readonly sections: readonly SearchableSection<Id>[]
  /** Sections offered by name only (not rendered while searching). */
  readonly nameOnly: readonly Id[]
  readonly renderSection: (id: Id) => ReactElement
  readonly onOpenSection: (id: Id) => void
  /** Which sections have a match, for the nav markers. */
  readonly onMatchesChange: (ids: readonly Id[]) => void
}

export function SettingsSearchResults<Id extends string>(props: SettingsSearchResultsProps<Id>): ReactElement {
  const { query, sections, nameOnly, renderSection, onOpenSection, onMatchesChange } = props
  const words = queryWords(query)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [anyMatch, setAnyMatch] = useState(true)
  const matchesRef = useRef(onMatchesChange)
  matchesRef.current = onMatchesChange

  useLayoutEffect((): (() => void) => {
    const container = containerRef.current
    if (container === null) return (): void => undefined
    const apply = (): void => {
      const matched: Id[] = []
      for (const block of Array.from(container.querySelectorAll<HTMLElement>('[data-settings-search-section]'))) {
        const id = block.dataset['settingsSearchSection'] as Id
        const label = sections.find((s) => s.id === id)?.label ?? id
        const whole = sectionMatches(id, label, words)
        const body = block.querySelector('[data-settings-search-body]')
        const visible = body === null ? 0 : applyRowFilter(body, words, whole)
        const show = whole || visible > 0
        block.toggleAttribute('hidden', !show)
        if (show) matched.push(id)
      }
      setAnyMatch(matched.length > 0)
      matchesRef.current(matched)
    }
    apply()
    // Sections that load data after mounting (agent checks, logins) add rows later: filter those too.
    let frame = 0
    const observer = new MutationObserver((): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(apply)
    })
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    return (): void => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
    // words is derived from query; sections is a constant list.
  }, [query])

  return (
    <div ref={containerRef} className="flex flex-col gap-6" data-settings-search-results="">
      {sections.map((section) => (
        <section key={section.id} data-settings-search-section={section.id} aria-label={section.label} className="flex flex-col gap-3">
          <button
            type="button"
            onClick={(): void => onOpenSection(section.id)}
            className="flex items-center gap-1 self-start text-[11px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
            data-settings-search-open={section.id}
          >
            {section.label}
            <ChevronRight className="size-3" aria-hidden="true" />
          </button>
          {nameOnly.includes(section.id) ? (
            <p className="text-xs text-muted-foreground">Open this section to run its checks.</p>
          ) : (
            <div data-settings-search-body="" className="flex flex-col gap-4">
              {renderSection(section.id)}
            </div>
          )}
        </section>
      ))}
      {!anyMatch ? (
        <p className="py-8 text-center text-xs text-muted-foreground" data-settings-search-empty="">
          No setting matches “{query.trim()}”.
        </p>
      ) : null}
    </div>
  )
}
