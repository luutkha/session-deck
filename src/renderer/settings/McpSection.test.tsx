// D147: the Settings > MCP page. The repo has no DOM test environment, so this checks the first render with
// react-dom/server (effects do not run there: the page shows its checking state until main answers).
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../../shared/types'
import { MCP_HELP, MCP_PRESETS, McpSection } from './McpSection'

function renderSection(): string {
  const settings: AppSettings = DEFAULT_APP_SETTINGS
  return renderToStaticMarkup(
    <McpSection settings={settings} actions={{ updateSettings: async (): Promise<AppSettings> => settings }} />
  )
}

describe('McpSection (D147)', () => {
  it('renders the endpoint, port, token, allowed actions and client setup blocks', () => {
    const markup = renderSection()
    expect(markup).toContain('data-mcp=""')
    expect(markup).toContain('MCP endpoint')
    expect(markup).toContain(MCP_HELP)
    expect(markup).toContain('data-mcp-port=""')
    expect(markup).toContain('value="47321"')
    expect(markup).toContain('data-mcp-token=""')
    expect(markup).toContain('Allowed actions for MCP')
    for (const preset of MCP_PRESETS) {
      expect(markup).toContain(`data-mcp-preset="${preset.id}"`)
      expect(markup).toContain(preset.label)
    }
    expect(markup).toContain('data-mcp-clients=""')
    expect(markup).not.toContain('data-mcp-url=""')
    expect(markup).not.toContain('data-mcp-error=""')
  })
})
