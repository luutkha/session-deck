// D123: draws the toasts of toastBus at the bottom right.
import { useSyncExternalStore, type ReactElement } from 'react'
import { X } from 'lucide-react'
import { cn } from '../lib/utils'
import { currentToasts, dismissToast, subscribeToasts } from './toastBus'

export function Toaster(): ReactElement | null {
  const toasts = useSyncExternalStore(subscribeToasts, currentToasts, currentToasts)
  if (toasts.length === 0) return null
  return (
    <div className="pointer-events-none fixed bottom-10 right-4 z-[60] flex w-[min(420px,calc(100vw-32px))] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          data-toast={t.kind}
          className={cn('pointer-events-auto flex items-start gap-2 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg', t.kind === 'error' ? 'border-destructive/50' : 'border-border')}
        >
          <span className={cn('min-w-0 flex-1 break-words', t.kind === 'error' && 'text-destructive')}>{t.text}</span>
          {t.action !== undefined ? (
            <button type="button" data-toast-action="" className="shrink-0 font-medium underline-offset-2 hover:underline" onClick={(): void => { t.action?.run(); dismissToast(t.id) }}>
              {t.action.label}
            </button>
          ) : null}
          <button type="button" aria-label="Dismiss" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={(): void => dismissToast(t.id)}>
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  )
}
