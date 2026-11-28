// Office mode (D104): the phone answers card of the Office settings. The person switches the local page on, chooses its
// port and copies a link; the page itself is built by main. Everything here edits the settings draft, so it is saved
// with the rest of the form.

import { useState, type ReactElement } from 'react'
import { Copy, Smartphone } from 'lucide-react'
import type { OfficeRemoteAnswersSettings, OfficeRemoteView } from '../../shared/officeTypes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/** D104: the fixed port range a free port can come from (mirrors validateSettingsForm). */
const PORT_MIN = 1024
const PORT_MAX = 65535

export interface OfficeRemoteCardProps {
  readonly settings: OfficeRemoteAnswersSettings
  /** The page main runs now: its links and why it is not running. */
  readonly remote: OfficeRemoteView
  readonly onChange: (next: OfficeRemoteAnswersSettings) => void
}

export function OfficeRemoteCard({ settings, remote, onChange }: OfficeRemoteCardProps): ReactElement {
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null)
  const portValid =
    Number.isInteger(settings.port) && settings.port >= PORT_MIN && settings.port <= PORT_MAX

  function changePort(text: string): void {
    // An empty field is 0 on purpose: the draft then fails validation and Save stays disabled.
    const next = text.trim().length === 0 ? 0 : Number(text)
    onChange({ ...settings, port: Number.isFinite(next) ? next : 0 })
  }

  async function copy(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedUrl(url)
    } catch {
      // The clipboard can be unavailable (no focus); the button then stays "Copy" instead of claiming success.
      setCopiedUrl(null)
    }
  }

  return (
    <section data-office-remote="" aria-labelledby="office-remote-title" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Smartphone className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <h3 id="office-remote-title" className="text-[12px] font-semibold tracking-tight">
          Phone answers
        </h3>
      </div>

      <div className="flex items-center gap-2">
        <Switch
          id="office-remote-enabled"
          checked={settings.enabled}
          data-office-remote-enabled=""
          onCheckedChange={(checked): void => onChange({ ...settings, enabled: checked === true })}
        />
        <Label htmlFor="office-remote-enabled" className="text-[12px] font-normal text-foreground">
          Answer questions from my phone (same Wi-Fi)
        </Label>
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="office-remote-port" className="text-[11px] font-normal text-muted-foreground">
          Port
        </Label>
        <Input
          id="office-remote-port"
          data-office-remote-port=""
          type="number"
          inputMode="numeric"
          min={PORT_MIN}
          max={PORT_MAX}
          value={String(settings.port)}
          aria-invalid={!portValid}
          aria-label="Phone page port"
          className={cn('h-8 w-28 text-xs tabular-nums', !portValid && 'border-destructive')}
          onChange={(event): void => changePort(event.target.value)}
        />
        {!portValid ? (
          <p role="status" className="text-[11px] text-destructive">
            Use a whole number from {PORT_MIN} to {PORT_MAX}.
          </p>
        ) : null}
      </div>

      {remote.urls.length > 0 ? (
        <ul data-office-remote-urls="" className="flex flex-col gap-1">
          {remote.urls.map((url): ReactElement => (
            <li key={url} className="flex min-w-0 items-center gap-1.5 rounded-md border border-border/60 bg-background/60 px-2 py-1">
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" title={url}>
                {url}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0"
                data-office-remote-copy={url}
                onClick={(): void => {
                  void copy(url)
                }}
              >
                <Copy aria-hidden="true" />
                {copiedUrl === url ? 'Copied' : 'Copy'}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {remote.error !== undefined ? (
        <p role="alert" data-office-remote-error="" className="text-[11px] text-destructive">
          {remote.error}
        </p>
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        Anyone on your network with the link can answer. Windows may ask to allow the port.
      </p>
    </section>
  )
}
