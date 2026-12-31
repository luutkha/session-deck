// Office Setup screen: the agents and the models (D106, D107, D108): which agent a developer or an adviser
// runs on, which model it names, and the rules a model name has to follow before Save lets it through.

import { describe, expect, it } from 'vitest'
import {
  OFFICE_AGENT_LABELS,
  advisorAgent,
  advisorModel,
  advisorModelProblem,
  configAgent,
  developerAgent,
  developerModelHint,
  developerModelPlaceholder,
  setAdvisorAgent,
  setAdvisorModel,
  setDeveloperAgent
} from './agents'
import { DEVELOPER_MODEL_MAX } from './limits'
import { editorProblems } from './problems'
import { roleCards } from './roleCards'
import { DEFAULT_ADVISOR_AGENT } from './shared'
import { makeCustomRole, makeSettings } from './testHelpers'

describe('developer agent', () => {
  it('D106: defaults to Claude when the settings do not name an agent', () => {
    expect(configAgent({ model: '', extraInstructions: '' })).toBe('claude')
    const legacy = makeSettings({ developer: { model: '', extraInstructions: '' } })
    expect(developerAgent(legacy)).toBe('claude')
  })

  it('D106/D107: stores the chosen agent and reads it back', () => {
    const opencode = setDeveloperAgent(makeSettings(), 'opencode')
    expect(opencode.developer.agent).toBe('opencode')
    expect(developerAgent(opencode)).toBe('opencode')
    expect(setDeveloperAgent(opencode, 'opencode')).toBe(opencode)
    expect(setDeveloperAgent(opencode, 'claude').developer.agent).toBe('claude')
    const cursor = setDeveloperAgent(makeSettings(), 'cursor')
    expect(cursor.developer.agent).toBe('cursor')
    expect(developerAgent(cursor)).toBe('cursor')
  })

  it('D107: names every agent the Developer settings offer', () => {
    expect(OFFICE_AGENT_LABELS).toEqual({ claude: 'Claude Code', opencode: 'OpenCode', cursor: 'Cursor' })
  })

  it('D106: an OpenCode model may be provider/model; a Claude one may not', () => {
    const opencode = makeSettings({ developer: { model: 'opencode-go/deepseek-v4.1-flash', extraInstructions: '', agent: 'opencode' } })
    expect(editorProblems(opencode)).toEqual([])
    const claude = makeSettings({ developer: { model: 'opencode-go/deepseek-v4.1-flash', extraInstructions: '', agent: 'claude' } })
    expect(editorProblems(claude)).not.toEqual([])
  })

  it('D107: a Cursor model is a plain name or a bracket form', () => {
    for (const model of ['sonnet-4', 'gpt-5', 'claude-opus-4-8[context=1m]']) {
      const cursor = makeSettings({ developer: { model, extraInstructions: '', agent: 'cursor' } })
      expect(editorProblems(cursor)).toEqual([])
    }
    const bad = makeSettings({ developer: { model: 'sonnet 4', extraInstructions: '', agent: 'cursor' } })
    expect(editorProblems(bad)).not.toEqual([])
  })

  it('D107: hints and placeholders follow the agent', () => {
    expect(developerModelHint('cursor')).toBe("Cursor model, e.g. sonnet-4 or gpt-5; empty = Cursor's default.")
    expect(developerModelHint('opencode')).toBe(
      "provider/model, e.g. opencode-go/deepseek-v4.1-flash; empty = OpenCode's default."
    )
    expect(developerModelHint('claude')).toBe(
      "Empty uses the Office model; when that is empty too, Claude's default."
    )
    expect(developerModelPlaceholder('cursor')).toBe('sonnet-4')
  })
})

describe('D108: an adviser picks its agent and model', () => {
  it('defaults every adviser to Claude with no model of its own', () => {
    expect(DEFAULT_ADVISOR_AGENT).toBe('claude')
    for (const role of ['techlead', 'ba', 'sa', 'dba', 'tester'] as const) {
      expect(advisorAgent(makeSettings(), role)).toBe('claude')
      expect(advisorModel(makeSettings(), role)).toBe('')
    }
  })

  it('stores the agent and model of a built-in adviser in its override', () => {
    const opencode = setAdvisorAgent(makeSettings(), 'techlead', 'opencode')
    expect(opencode.templates.techlead).toEqual({ agent: 'opencode' })
    expect(advisorAgent(opencode, 'techlead')).toBe('opencode')
    const modeled = setAdvisorModel(opencode, 'techlead', 'opencode-go/deepseek-v4.1-flash')
    expect(modeled.templates.techlead).toEqual({ agent: 'opencode', model: 'opencode-go/deepseek-v4.1-flash' })
    expect(advisorModel(modeled, 'techlead')).toBe('opencode-go/deepseek-v4.1-flash')
  })

  it('drops the defaults again, so a built-in override stays minimal', () => {
    const edited = setAdvisorModel(setAdvisorAgent(makeSettings(), 'ba', 'cursor'), 'ba', 'sonnet-4')
    expect(edited.templates.ba).toEqual({ agent: 'cursor', model: 'sonnet-4' })
    // Back to Claude keeps the model, which still differs from the default.
    const backToClaude = setAdvisorAgent(edited, 'ba', 'claude')
    expect(backToClaude.templates.ba).toEqual({ model: 'sonnet-4' })
    const cleared = setAdvisorModel(backToClaude, 'ba', '')
    expect(cleared.templates.ba).toBeUndefined()
  })

  it('stores the agent and model on a custom role and reads them back', () => {
    const settings = makeSettings({ customRoles: [makeCustomRole('custom-qa')] })
    const opencode = setAdvisorAgent(settings, 'custom-qa', 'opencode')
    expect(opencode.customRoles[0]?.agent).toBe('opencode')
    expect(advisorAgent(opencode, 'custom-qa')).toBe('opencode')
    const modeled = setAdvisorModel(opencode, 'custom-qa', 'opencode-go/deepseek-v4.1-flash')
    expect(modeled.customRoles[0]?.model).toBe('opencode-go/deepseek-v4.1-flash')
    expect(advisorModel(modeled, 'custom-qa')).toBe('opencode-go/deepseek-v4.1-flash')
    expect(advisorAgent(modeled, 'ba')).toBe('claude')
  })

  it('leaves the settings alone for a custom role that is not there', () => {
    const settings = makeSettings()
    expect(setAdvisorAgent(settings, 'custom-gone', 'opencode')).toBe(settings)
    expect(setAdvisorModel(settings, 'custom-gone', 'sonnet-4')).toBe(settings)
  })

  it('validates an adviser model per agent', () => {
    expect(advisorModelProblem('opencode-go/deepseek-v4.1-flash', 'opencode')).toBeNull()
    expect(advisorModelProblem('opencode-go/deepseek-v4.1-flash', 'claude')).toBe(
      'The adviser model name may use letters, digits and . _ : [ ] = - only.'
    )
    expect(advisorModelProblem('claude-opus-4-8[context=1m]', 'cursor')).toBeNull()
    expect(advisorModelProblem('sonnet 4', 'cursor')).toBe(
      'The adviser model name may use letters, digits and . _ : [ ] = - only.'
    )
    expect(advisorModelProblem('m'.repeat(DEVELOPER_MODEL_MAX + 1), 'opencode')).toBe(
      `The adviser model name must be ${String(DEVELOPER_MODEL_MAX)} characters or fewer.`
    )
    expect(advisorModelProblem('', 'claude')).toBeNull()
  })

  it('flags an adviser model its agent refuses before Save', () => {
    const opencode = setAdvisorModel(
      setAdvisorAgent(makeSettings(), 'sa', 'opencode'),
      'sa',
      'opencode-go/deepseek-v4.1-flash'
    )
    expect(editorProblems(opencode)).toEqual([])
    const claude = setAdvisorModel(makeSettings(), 'sa', 'opencode-go/deepseek-v4.1-flash')
    expect(editorProblems(claude)).toContain('The adviser model name may use letters, digits and . _ : [ ] = - only.')
  })

  it('puts each adviser card\'s agent on the card, but not on the Developer', () => {
    const settings = setAdvisorAgent(
      makeSettings({ customRoles: [makeCustomRole('custom-qa')] }),
      'custom-qa',
      'cursor'
    )
    const byRole = new Map(roleCards(settings).map((card) => [card.role, card]))
    expect(byRole.get('techlead')?.agent).toBe('claude')
    expect(byRole.get('custom-qa')?.agent).toBe('cursor')
    expect(byRole.get('developer')?.agent).toBeUndefined()
  })
})
