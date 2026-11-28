import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { OFFICE_ROLES } from '../../shared/officeTypes'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER } from './officeContract'
import { composeOfficePrompt, officeLaunchArgs, officeMcpConfigText, officePaths, officeToolGuide } from './officeLaunch'

describe('office launch files', () => {
  const paths = officePaths('C:/data', join)

  it('keeps every Office launch file under <userData>/office', () => {
    expect(paths.dir).toBe(join('C:/data', 'office'))
    expect(paths.promptFor('dev-1_2')).toBe(join('C:/data', 'office', 'prompts', 'dev-1_2.md'))
    expect(paths.mcpConfigFor('dev-1_2')).toBe(join('C:/data', 'office', 'mcp', 'dev-1_2.json'))
  })

  it('turns characters unsafe in a file name into underscores', () => {
    const prompt = paths.promptFor('a b/c:d')
    expect(prompt).toBe(join('C:/data', 'office', 'prompts', 'a_b_c_d.md'))
    // The id must not survive as path syntax: only the folder and the drive keep separators or a colon.
    expect(prompt.slice(join('C:/data', 'office', 'prompts').length + 1)).toBe('a_b_c_d.md')
    expect(paths.promptFor('../x')).toBe(join('C:/data', 'office', 'prompts', '___x.md'))
  })

  it('gives each session its own prompt and config file', () => {
    expect(paths.promptFor('one')).not.toBe(paths.promptFor('two'))
    expect(paths.mcpConfigFor('one')).not.toBe(paths.mcpConfigFor('two'))
  })

  it('points the session at the shared server with the token, the role and the session id', () => {
    const config = JSON.parse(officeMcpConfigText(4321, 'tok', { role: 'developer', sessionId: 'dev-7' })) as unknown
    expect(config).toEqual({
      mcpServers: {
        office: {
          type: 'http',
          url: 'http://127.0.0.1:4321/mcp',
          headers: {
            Authorization: 'Bearer tok',
            [OFFICE_ROLE_HEADER]: 'developer',
            [OFFICE_SESSION_HEADER]: 'dev-7'
          }
        }
      }
    })
  })

  it('names the Office server and the tools of each role', () => {
    const developer = officeToolGuide('developer')
    expect(developer).toContain('office_report')
    expect(developer).toContain('office_ask')
    expect(developer).toContain('mcp__office__office_')

    const techlead = officeToolGuide('techlead')
    for (const tool of ['office_create_task', 'office_create_developer', 'office_assign', 'office_ask', 'office_raise_question', 'office_list_questions', 'office_resume_task', 'office_set_task_status']) {
      expect(techlead).toContain(tool)
    }

    for (const role of ['ba', 'sa', 'dba'] as const) {
      const guide = officeToolGuide(role)
      expect(guide).toContain('office_ask')
      expect(guide).toContain('office_list_tasks')
      expect(guide).not.toContain('office_create_task')
      expect(guide).toContain('own session text')
    }
  })

  it('differs per role and stays a short paragraph', () => {
    const guides = OFFICE_ROLES.map((role) => officeToolGuide(role))
    expect(new Set(guides).size).toBe(OFFICE_ROLES.length)
    for (const guide of guides) {
      const lines = guide.split('\n')
      expect(lines.length).toBeGreaterThanOrEqual(4)
      expect(lines.length).toBeLessThanOrEqual(10)
    }
  })

  it('passes the MCP config, the prompt file and the model; an empty model is left to Claude', () => {
    const files = { mcpConfig: 'C:/data/office/mcp/s.json', prompt: 'C:/data/office/prompts/s.md' }
    expect(officeLaunchArgs(files, 'sonnet')).toEqual(['--mcp-config', files.mcpConfig, '--append-system-prompt-file', files.prompt, '--model', 'sonnet'])
    expect(officeLaunchArgs(files, '')).toEqual(['--mcp-config', files.mcpConfig, '--append-system-prompt-file', files.prompt])
  })

  it('puts the tool guide after the rendered template, one blank line apart', () => {
    expect(composeOfficePrompt('You are a Developer.', 'developer')).toBe(`You are a Developer.\n\n${officeToolGuide('developer')}`)
  })
})
