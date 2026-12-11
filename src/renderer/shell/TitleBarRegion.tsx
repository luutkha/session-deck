import type { ReactElement, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { needsTrafficLightsGutter } from './titleBarChrome'

export interface TitleBarRegionProps {
  readonly className?: string
  /** Leave room for the native min/max/close buttons drawn by the title bar overlay (top-right). */
  readonly reserveWindowControls?: boolean
  /**
   * D138: leave room for macOS traffic lights (top-left). No-op on Windows/Linux.
   * Use on the leftmost title-bar strip (mode switch; tab bar when the sidebar is hidden).
   */
  readonly reserveTrafficLights?: boolean
  readonly children?: ReactNode
}

/**
 * A window drag area (Electron `app-region: drag`). Interactive children must add `app-no-drag`,
 * otherwise clicks on them start a window move instead.
 */
export function TitleBarRegion({
  className,
  reserveWindowControls = false,
  reserveTrafficLights = false,
  children
}: TitleBarRegionProps): ReactElement {
  return (
    <div
      className={cn(
        'app-drag',
        reserveWindowControls && 'shell-window-controls-reserve',
        reserveTrafficLights && needsTrafficLightsGutter() && 'shell-traffic-lights-reserve',
        className
      )}
    >
      {children}
    </div>
  )
}
