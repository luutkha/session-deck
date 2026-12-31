import { describe, expect, it } from 'vitest'
import { macMenuTemplate, MAC_MENU_ROLES } from './macMenu'

describe('macOS menu (D151 #30)', () => {
  it('keeps the app, Edit and Window menus and nothing that takes app keys', () => {
    const template = macMenuTemplate('SessionDeck')
    expect(template.map((m) => m.label)).toEqual(['SessionDeck', 'Edit', 'Window'])
    const roles = template.flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : [])).map((i) => i.role).filter((r) => r !== undefined)
    expect(roles).toEqual([...MAC_MENU_ROLES])
    for (const taken of ['close', 'reload', 'forceReload', 'zoomIn', 'zoomOut', 'resetZoom', 'toggleDevTools', 'togglefullscreen']) expect(roles).not.toContain(taken)
  })
})
