// Office mode (D101): what the Office types into a session — the trust-resisting prompt, the long brief written
// to a file (D119) and the task's last step (D102). The scope wait (D122) is held here too.

import type { OfficeWiringContext } from './context'
import type { OfficeAdvisorRole } from '../../../shared/officeTypes'
import type { OfficeCaller, OfficeTask } from '../officeContract'
import { officeFileId } from '../officeLaunch'
import { OFFICE_TRUST_SEND_RETRIES, OFFICE_TRUST_SEND_RETRY_MS, assertPromptTyped, briefNeedsFile, briefPointerText, isTrustRefusal } from '../officeWiringLogic'
import { scopeBlockersFor, scopeWaitNote } from './rules'

export interface CreateMessagingDeps extends Pick<OfficeWiringContext, 'addActivity' | 'addFlow' | 'briefsDir' | 'deps' | 'io' | 'officeTasks' | 'sessionNameOf' | 'template' | 'workspaceDir'> {}

export interface CreateMessagingCapability extends Pick<OfficeWiringContext, 'logTool' | 'sendPromptResistingTrust' | 'sendOfficeText' | 'pendingSetupNotes' | 'pendingScopeAssignments' | 'markScopeWait' | 'sendStep' | 'officeAdvisorCwd'> {}

export function createMessaging(ctx: CreateMessagingDeps): CreateMessagingCapability {

  const {
    addActivity,
    addFlow,
    briefsDir,
    deps,
    io,
    officeTasks,
    sessionNameOf,
    template,
    workspaceDir
  } = ctx

  /**
   * D120: one Office tool call in its task's activity. The caller is known here (the host passes it per call), so a
   * developer reads by its name and an adviser by its title; without either the tool name still says who acted.
   */
  const logTool = (caller: OfficeCaller, tool: string, detail: string, taskId?: string): void => {
    if (taskId === undefined || taskId.trim().length === 0) return
    const actor = caller.role === 'developer' ? sessionNameOf(caller.sessionId) : template(caller.role).title
    addActivity({ at: io.now(), taskId, actor, kind: 'tool', text: `${tool}: ${detail}` })
  }

  /**
   * D101: a freshly launched Office session may still show Claude's folder-trust menu when the first brief lands.
   * Auto-trust answers it; retry like Jarvis schedules so handoff does not fail the race.
   */
  const sendPromptResistingTrust = async (sessionId: string, text: string): Promise<string> => {
    let result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
    for (let attempt = 0; attempt < OFFICE_TRUST_SEND_RETRIES && isTrustRefusal(result); attempt += 1) {
      // D101 auto-trust answers Down+Enter on its own; wait for that (and for the menu to leave rawOutput).
      await new Promise<void>((resolve) => setTimeout(resolve, OFFICE_TRUST_SEND_RETRY_MS))
      result = await deps.runJarvisTool('send_prompt', { session: sessionId, text, when: 'auto' })
    }
    return result
  }

  /**
   * D119: send_prompt refuses a prompt over 4000 characters, so a long brief is written under briefs/ and the session
   * gets the file's path plus the brief's first line. Returns send_prompt's own result text.
   */
  const sendOfficeText = async (
    fileKey: string,
    sessionId: string,
    text: string,
    briefTaskId?: string
  ): Promise<string> => {
    let payload = text
    if (briefNeedsFile(text)) {
      const path = io.join(briefsDir, `${officeFileId(fileKey)}-${io.now()}.md`)
      await io.mkdir(briefsDir)
      await io.writeFile(path, text.endsWith('\n') ? text : `${text}\n`)
      // D120: the drawer's "Open brief" needs the newest file a task's long prompt was written to.
      if (briefTaskId !== undefined) await officeTasks.update(briefTaskId, { briefPath: path })
      payload = briefPointerText(path, text)
    }
    const result = await sendPromptResistingTrust(sessionId, payload)
    assertPromptTyped(sessionNameOf(sessionId), result)
    return result
  }

  /**
   * D120: a setup note that has no task yet waits for the first prompt of that session (office_assign_developer
   * creates the developer before it knows which task the brief belongs to).
   */
  const pendingSetupNotes = new Map<string, string>()

  /** D122: an assignment held for overlapping files keeps its instructions until the scope clears. */
  const pendingScopeAssignments = new Map<
    string,
    { readonly sessionId: string; readonly label: string; readonly text: string }
  >()

  const markScopeWait = async (task: OfficeTask, blockers: readonly OfficeTask[]): Promise<void> => {
    const ids = blockers.map((blocker) => blocker.id)
    const current = task.scopeWait ?? []
    if (current.length === ids.length && current.every((id, index) => id === ids[index])) return
    const note = scopeWaitNote(blockers)
    await officeTasks.update(task.id, { scopeWait: ids, note })
    addFlow(task.id, note)
  }

  /** D102: the one path for "send a prompt for a task"; what it typed becomes the task's last step (Retry). */
  const sendStep = async (taskId: string, sessionId: string, label: string, text: string): Promise<void> => {
    if (label.startsWith('Assignment to ')) {
      const task = await officeTasks.get(taskId)
      if (task?.scope !== undefined && task.scope.length > 0) {
        const blockers = scopeBlockersFor(task, await officeTasks.list())
        if (blockers.length > 0) {
          // D122: office_assign has already recorded its session here. Keep it idle and resume this exact brief later.
          pendingScopeAssignments.set(taskId, { sessionId, label, text })
          await markScopeWait(task, blockers)
          return
        }
      }
      pendingScopeAssignments.delete(taskId)
      if (task !== undefined && (task.scopeWait?.length ?? 0) > 0) {
        await officeTasks.update(taskId, { scopeWait: null })
      }
    }
    // D120: a worktree setup finished before this first prompt: record it on the task before the work starts.
    const pendingSetup = pendingSetupNotes.get(sessionId)
    if (pendingSetup !== undefined) {
      pendingSetupNotes.delete(sessionId)
      try {
        await officeTasks.update(taskId, { note: pendingSetup })
        addActivity({ at: io.now(), taskId, actor: 'Office', kind: 'flow', text: pendingSetup })
      } catch (error) {
        deps.onError('office worktree setup note', error)
      }
    }
    await sendOfficeText(taskId, sessionId, text, taskId)
    // D119: even when only the pointer was typed, the FULL brief is the step Retry must resend (through a file again).
    await officeTasks.update(taskId, { lastStep: { sessionId, label, prompt: text, at: io.now() } })
    // D120: the task's activity shows every prompt the office typed, and into which session.
    addActivity({
      at: io.now(),
      taskId,
      actor: 'Office',
      kind: 'prompt',
      text: `${label} → ${sessionNameOf(sessionId)}`
    })
  }

  /** Where an adviser session starts; non-Claude advisers get their own workspace folder for local tool/rule files. */
  const officeAdvisorCwd = (role?: OfficeAdvisorRole): string => {
    if (role === undefined) return workspaceDir
    const roleTemplate = template(role)
    if (roleTemplate.agent === 'claude') return workspaceDir
    const folder = io.join(workspaceDir, roleTemplate.hubFolder)
    try {
      io.mkdirSync(folder)
    } catch (error) {
      deps.onError('office adviser folder', error)
    }
    return folder
  }

  return {
    logTool,
    sendPromptResistingTrust,
    sendOfficeText,
    pendingSetupNotes,
    pendingScopeAssignments,
    markScopeWait,
    sendStep,
    officeAdvisorCwd
  }

}
