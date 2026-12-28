import { describe, expect, it } from 'vitest'
import { conversationHtml, conversationMarkdown, escapeHtml, exportFileName, type ExportMeta } from './conversationExport'

const meta: ExportMeta = { sessionName: 'API: fix/login', agent: 'claude', folder: '/repo/api', exportedAt: new Date(2026, 11, 28, 9, 5).getTime() }
const messages = [
  { role: 'user' as const, text: 'Why does **login** fail?', at: new Date(2026, 11, 28, 9, 0).getTime() },
  { role: 'assistant' as const, text: 'Because:\n\n```js\nif (a < b) x()\n```\n<script>alert(1)</script>\n\n[docs](https://x.dev) [bad](javascript:alert(1)) ![p](file:///etc/passwd)', at: null }
]

describe('conversation export (D123 #17)', () => {
  it('names the file from the session and the day', () => {
    expect(exportFileName(meta, 'markdown')).toBe('API fix login 2026-12-28.md')
    expect(exportFileName({ ...meta, sessionName: '///' }, 'html')).toBe('conversation 2026-12-28.html')
  })

  it('Markdown keeps every message with who and when', () => {
    const md = conversationMarkdown(messages, meta)
    expect(md.startsWith('# API: fix/login\n\n- Agent: claude\n- Folder: `/repo/api`\n- Exported: 2026-12-28 09:05')).toBe(true)
    expect(md).toContain('### You · 2026-12-28 09:00\n\nWhy does **login** fail?')
    expect(md).toContain('### Claude\n\nBecause:')
    expect(md).toContain('text only; tool calls')
  })

  it('HTML renders markdown, escapes raw HTML, keeps only safe links, and blocks scripts by CSP', () => {
    const html = conversationHtml(messages, { ...meta, agent: 'opencode' })
    expect(html).toContain('<strong>login</strong>')
    expect(html).toContain('<pre><code class="language-js">if (a &lt; b) x()')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('<a href="https://x.dev">docs</a>')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('file:///etc/passwd"')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('<div class="who">OpenCode</div>')
    expect(html).toContain('<title>API: fix/login</title>')
    expect(escapeHtml(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
  })
})
