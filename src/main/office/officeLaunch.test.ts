import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { OFFICE_ROLES, type OfficeRole } from '../../shared/officeTypes'
import { OFFICE_ROLE_HEADER, OFFICE_SESSION_HEADER } from './officeContract'
import {
  composeOfficePrompt,
  CURSOR_OFFICE_FILES,
  cursorRuleText,
  mergeCursorMcpFile,
  officeCursorMcpConfig,
  officeLaunchArgs,
  officeMcpConfigText,
  officeOpencodeConfig,
  officePaths,
  officeToolGuide,
  roleOpening,
  type OfficeRoleBrief
} from './officeLaunch'

/** The template fields the guide reads: every built-in title, no summary. */
function brief(role: OfficeRole): OfficeRoleBrief {
  return { title: role, summary: '' }
}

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

  it('gives OpenCode the same shared server, the prompt as instructions and the model', () => {
    const config = officeOpencodeConfig(
      4321,
      'tok',
      { role: 'developer', sessionId: 'dev-7' },
      'C:/data/office/prompts/dev-7.md',
      'anthropic/claude-sonnet-4'
    )
    expect(config).toEqual({
      mcp: {
        office: {
          type: 'remote',
          url: 'http://127.0.0.1:4321/mcp',
          headers: {
            Authorization: 'Bearer tok',
            [OFFICE_ROLE_HEADER]: 'developer',
            [OFFICE_SESSION_HEADER]: 'dev-7'
          },
          enabled: true
        }
      },
      instructions: ['C:/data/office/prompts/dev-7.md'],
      model: 'anthropic/claude-sonnet-4'
    })
  })

  it('leaves the model out when it is empty, so OpenCode keeps its own default', () => {
    const config = officeOpencodeConfig(1234, 'tok', { role: 'ba', sessionId: 'ba-1' }, 'ba-1.md', '   ')

    expect('model' in config).toBe(false)
    expect(config.instructions).toEqual(['ba-1.md'])
    expect(config.mcp).toEqual({
      office: {
        type: 'remote',
        url: 'http://127.0.0.1:1234/mcp',
        headers: {
          Authorization: 'Bearer tok',
          [OFFICE_ROLE_HEADER]: 'ba',
          [OFFICE_SESSION_HEADER]: 'ba-1'
        },
        enabled: true
      }
    })
  })

  it('gives Cursor the same server and headers as Claude, under its own server name', () => {
    const entry = officeCursorMcpConfig(4321, 'tok', { role: 'developer', sessionId: 'dev-7' })

    expect(entry).toEqual({
      url: 'http://127.0.0.1:4321/mcp',
      headers: {
        Authorization: 'Bearer tok',
        [OFFICE_ROLE_HEADER]: 'developer',
        [OFFICE_SESSION_HEADER]: 'dev-7'
      }
    })
  })

  it('writes a Cursor mcp file with the Office entry when there is none yet', () => {
    const entry = officeCursorMcpConfig(4321, 'tok', { role: 'developer', sessionId: 'dev-7' })

    expect(JSON.parse(mergeCursorMcpFile(null, entry))).toEqual({ mcpServers: { 'sessiondeck-office': entry } })
    expect(mergeCursorMcpFile('   ', entry).endsWith('\n')).toBe(true)
  })

  it("merges the Office entry into a repo's own mcp file and keeps every other key and server", () => {
    const entry = officeCursorMcpConfig(4321, 'tok', { role: 'developer', sessionId: 'dev-7' })
    const existing = `${JSON.stringify({ version: 2, mcpServers: { docs: { url: 'https://docs.example/mcp' } } }, null, 2)}\n`

    const merged = JSON.parse(mergeCursorMcpFile(existing, entry)) as {
      version: number
      mcpServers: Record<string, unknown>
    }

    expect(merged.version).toBe(2)
    expect(merged.mcpServers).toEqual({ docs: { url: 'https://docs.example/mcp' }, 'sessiondeck-office': entry })
  })

  it("refuses a Cursor mcp file it cannot read instead of overwriting the person's file", () => {
    const entry = officeCursorMcpConfig(4321, 'tok', { role: 'developer', sessionId: 'dev-7' })

    expect(() => mergeCursorMcpFile('{ not json', entry)).toThrow(/not valid JSON/)
    expect(() => mergeCursorMcpFile('[1, 2]', entry)).toThrow(/JSON object/)
    expect(() => mergeCursorMcpFile('"text"', entry)).toThrow(/JSON object/)
    // A file whose mcpServers is not an object cannot take the entry either: the caller reports it.
    expect(() => mergeCursorMcpFile('{"mcpServers": []}', entry)).toThrow(/mcpServers/)
  })

  it('writes a Cursor rule that always applies, with the prompt under its frontmatter', () => {
    expect(cursorRuleText('# Role\n\nYou are a Developer.\n')).toBe(
      '---\nalwaysApply: true\n---\n\n# Role\n\nYou are a Developer.\n'
    )
    expect(cursorRuleText('   ')).toBe('---\nalwaysApply: true\n---\n\n\n')
  })

  it('names the two project files a Cursor developer needs', () => {
    expect(CURSOR_OFFICE_FILES).toEqual(['.cursor/mcp.json', '.cursor/rules/sessiondeck-office.mdc'])
  })

  it('names the Office server and the tools of each role', () => {
    const developer = officeToolGuide('developer', brief('developer'))
    expect(developer).toContain('office_report')
    expect(developer).toContain('office_ask')
    expect(developer).toContain('mcp__office__office_')

    const techlead = officeToolGuide('techlead', brief('techlead'))
    for (const tool of ['office_create_task', 'office_assign_developer', 'office_ask', 'office_raise_question', 'office_list_questions', 'office_resume_task', 'office_set_task_status', 'office_list_repos']) {
      expect(techlead).toContain(tool)
    }

    const ba = officeToolGuide('ba', brief('ba'))
    expect(ba).toContain('office_ask')
    expect(ba).toContain('office_list_tasks')
    expect(ba).toContain('office_raise_question')
    expect(ba).not.toContain('office_create_task')
    expect(ba).toContain('NEVER ask the real person in your session')

    for (const role of ['sa', 'dba'] as const) {
      const guide = officeToolGuide(role, brief(role))
      expect(guide).toContain('office_ask')
      expect(guide).toContain('office_list_tasks')
      expect(guide).not.toContain('office_create_task')
      expect(guide).toContain('own session text')
      expect(guide).toContain('NEVER ask the real person')
    }

    const pm = officeToolGuide('pm', brief('pm'))
    expect(pm).toContain('office_handoff')
    expect(pm).toContain('office_set_task_status')
    expect(pm).toContain('NEVER ask the real person in your session')
  })

  it('tells the Tech Lead to decide per task which advisers it needs and to use the Tester', () => {
    const techlead = officeToolGuide('techlead', brief('techlead'))
    expect(techlead).toContain('Decide per task which advisers you really need')
    expect(techlead).toContain('a small, clear task may need none')
    expect(techlead).toContain('pass task_id to office_ask')
    expect(techlead).toContain('office_request_test')
    expect(techlead).toContain('required before done')
    expect(techlead).toContain('failures go back to the developer')
  })

  it('gives the Tester its own guide: test the developer folder, never edit, end with a verdict', () => {
    const tester = officeToolGuide('tester', brief('tester'))
    expect(tester).toContain('You are the Tester')
    for (const tool of [
      'office_ask',
      'office_list_tasks',
      'office_report',
      'office_test_report',
      'office_raise_question',
      'office_list_questions',
      'office_resume_task'
    ]) {
      expect(tester).toContain(tool)
    }
    expect(tester).not.toContain('office_create_task')
    expect(tester).toContain('"[Office] Test task"')
    expect(tester).toContain('work folder')
    expect(tester).toContain('acceptance criterion')
    expect(tester).toContain('edge cases')
    expect(tester).toContain('Never edit code or commit')
    expect(tester).toContain('pass/fail')
    expect(tester).toContain('office_test_report')
    expect(tester).toContain('NEVER ask the real person in your session')
    expect(tester).toContain('Ask BA')
    expect(tester).toContain('Tech Lead')
    expect(tester).toContain('office_ask first')
    expect(tester).toContain('office_report "blocked" alone does not reach them')
    expect(tester).toContain('Reports inbox')
    expect(tester).toContain('Jira')
    expect(tester).toContain('own session text')
  })

  it('tells the Tech Lead to ask advisers before the Question hub, wait out a hold and close with a report', () => {
    const techlead = officeToolGuide('techlead', brief('techlead'))
    expect(techlead).toContain('office_list_repos')
    expect(techlead).toContain('Ask BA/SA/DBA with office_ask before the Question hub')
    expect(techlead).toContain('office_raise_question')
    expect(techlead).toContain('ALL questions at once')
    expect(techlead).toContain('recommendation')
    expect(techlead).toContain('on hold')
    expect(techlead).toContain('NEVER ask the real person in your session')
    expect(techlead).toContain('report')
  })

  it('gives every role office_get_task, so any brief can point at the task text (D119)', () => {
    for (const role of OFFICE_ROLES) {
      expect(officeToolGuide(role, brief(role)), role).toContain('office_get_task')
    }
    const custom = officeToolGuide('custom-ux', { title: 'UX Reviewer', summary: 'Checks flows.' })
    expect(custom).toContain('office_get_task')
  })

  it('gives the Tech Lead office_assign_developer: create and assign in one call (D119)', () => {
    const techlead = officeToolGuide('techlead', brief('techlead'))
    expect(techlead).toContain('office_assign_developer starts a developer and assigns it that task in one call')
    expect(techlead).toContain('office_create_task turns the solution into a developer task')
  })

  it('gives an adviser that can own a handed-off task office_report, back to the PM (D119)', () => {
    const handback = 'report done with office_report; the task goes back to the PM to pick the next owner.'
    for (const role of ['ba', 'sa', 'dba'] as const) {
      expect(officeToolGuide(role, brief(role)), role).toContain(handback)
    }
    const custom = officeToolGuide('custom-ux', { title: 'UX Reviewer', summary: 'Checks flows.' })
    expect(custom).toContain(handback)
    expect(officeToolGuide('developer', brief('developer'))).not.toContain(handback)
  })

  it('tells the PM when to close a task (D119)', () => {
    expect(officeToolGuide('pm', brief('pm'))).toContain(
      'Close a task with office_set_task_status done once its owner reports done and a report exists.'
    )
  })

  it('D120: every guide with office_ask says a slow answer arrives later in the session', () => {
    for (const role of [...OFFICE_ROLES, 'custom-ux'] as const) {
      const guide = officeToolGuide(role, { title: 'UX Reviewer', summary: 'Checks flows.' })
      expect(guide, role).toContain('slow')
      expect(guide, role).toContain('arrives in your session later')
    }
  })

  it('D120: the Tester guide explains criteria and commands, and advisers know office_review_report', () => {
    const tester = officeToolGuide('tester', brief('tester'))
    expect(tester).toContain('criteria [{ index, pass, note }]')
    expect(tester).toContain('commands [{ command, exitCode }]')
    expect(tester).toContain('one result per acceptance criterion (0-based)')
    expect(tester).toContain('A pass needs every criterion passing')

    for (const role of ['techlead', 'ba', 'sa', 'dba', 'tester', 'custom-ux'] as const) {
      const guide = officeToolGuide(role, { title: 'UX Reviewer', summary: 'Checks flows.' })
      expect(guide, role).toContain('If the app asks you to review a task, use office_review_report.')
    }
    expect(officeToolGuide('pm', brief('pm'))).not.toContain('office_review_report')
    expect(officeToolGuide('developer', brief('developer'))).not.toContain('office_review_report')
  })

  it('D120: the Developer guide explains the attempt and the failures that come back to it', () => {
    const developer = officeToolGuide('developer', brief('developer'))
    expect(developer).toContain('pass the attempt number your assignment names')
    expect(developer).toContain('"[Office] ... found problems on ..."')
    expect(developer).toContain('report done again with the attempt number')
  })

  it('D120: the Tech Lead guide puts criteria on sub-tasks and waits for the app instead of polling', () => {
    const techlead = officeToolGuide('techlead', brief('techlead'))
    expect(techlead).toContain('acceptance criteria go on each sub-task with office_create_task acceptance')
    expect(techlead).toContain('the app moves the work along (Tester, then reviewer)')
    expect(techlead).toContain('wait for its report request instead of polling')
  })

  it('differs per role and stays a short paragraph', () => {
    const guides = OFFICE_ROLES.map((role) => officeToolGuide(role, brief(role)))
    expect(new Set(guides).size).toBe(OFFICE_ROLES.length)
    for (const guide of guides) {
      const lines = guide.split('\n')
      expect(lines.length).toBeGreaterThanOrEqual(4)
      expect(lines.length).toBeLessThanOrEqual(10)
    }
  })

  it('opens a built-in with its fixed sentence and a custom role with its title and summary', () => {
    expect(roleOpening('dba', { title: 'Data Wrangler', summary: 'owns imports' })).toBe(
      'You are the Database Administrator: you answer questions about the schema and the data.'
    )

    const custom = 'custom-ux' as const
    expect(roleOpening(custom, { title: 'UX Reviewer', summary: 'Checks flows and wording.' })).toBe(
      'You are the UX Reviewer: Checks flows and wording.'
    )
    expect(roleOpening(custom, { title: 'UX Reviewer', summary: '   ' })).toBe('You are the UX Reviewer.')

    // A custom adviser is an adviser, not a developer or the Tech Lead.
    const guide = officeToolGuide(custom, { title: 'UX Reviewer', summary: 'Checks flows and wording.' })
    expect(guide.startsWith('You are the UX Reviewer: Checks flows and wording. ')).toBe(true)
    expect(guide).toContain('office_list_tasks')
    expect(guide).not.toContain('office_create_developer')
  })

  it('passes the MCP config, the prompt file and the model; an empty model is left to Claude', () => {
    const files = { mcpConfig: 'C:/data/office/mcp/s.json', prompt: 'C:/data/office/prompts/s.md' }
    expect(officeLaunchArgs(files, 'sonnet')).toEqual(['--mcp-config', files.mcpConfig, '--append-system-prompt-file', files.prompt, '--model', 'sonnet'])
    expect(officeLaunchArgs(files, '')).toEqual(['--mcp-config', files.mcpConfig, '--append-system-prompt-file', files.prompt])
  })

  it('D120: passes --effort only when the adviser has one', () => {
    const files = { mcpConfig: 'm.json', prompt: 'p.md' }
    expect(officeLaunchArgs(files, 'sonnet', [], 'high')).toEqual([
      '--mcp-config', 'm.json',
      '--append-system-prompt-file', 'p.md',
      '--model', 'sonnet',
      '--effort', 'high'
    ])
    expect(officeLaunchArgs(files, '', [], '')).toEqual(['--mcp-config', 'm.json', '--append-system-prompt-file', 'p.md'])
  })

  it('adds one --add-dir per non-empty folder, after the model', () => {
    const files = { mcpConfig: 'm.json', prompt: 'p.md' }
    const args = officeLaunchArgs(files, 'sonnet', ['C:/repos/a', '  ', 'C:/shared with spaces'])
    expect(args).toEqual([
      '--mcp-config', 'm.json',
      '--append-system-prompt-file', 'p.md',
      '--model', 'sonnet',
      '--add-dir', 'C:/repos/a',
      '--add-dir', 'C:/shared with spaces'
    ])
    expect(officeLaunchArgs(files, '', [])).toEqual(['--mcp-config', 'm.json', '--append-system-prompt-file', 'p.md'])
  })

  it('puts the tool guide after the rendered template, one blank line apart', () => {
    expect(composeOfficePrompt('You are a Developer.', 'developer', brief('developer'))).toBe(
      `You are a Developer.\n\n${officeToolGuide('developer', brief('developer'))}`
    )
  })

  it('appends the user extra instructions only when they are not blank', () => {
    const base = composeOfficePrompt('Prompt.', 'developer', brief('developer'))
    expect(composeOfficePrompt('Prompt.', 'developer', brief('developer'), '   ')).toBe(base)
    expect(composeOfficePrompt('Prompt.', 'developer', brief('developer'), 'Use tabs.\nRun tests.')).toBe(
      `${base}\n\nExtra instructions from the user:\nUse tabs.\nRun tests.`
    )
  })
})
