// The fork of a conversation (D52): Claude forks its own, an OpenCode conversation is COPIED through
// `session export` / `session import` (D79), so the ids of the export are remapped before the import.

import type { Id, Session } from '../../../shared/types'
import { errorMessage } from '../../../shared/guards'
import { validateCwd } from '../startOptions'
import { transcriptExists } from '../transcript'
import { listOpencodeSessions } from '../../opencode/sessions'
import { isSessionExport, parseImportedSessionId, pickNewSessionId, remapExportIds, writeForkFile } from '../../opencode/fork'
import type { SessionControllerContext } from './context'
import type { StartupCapability } from './startup'

/** Session names are at most 100 characters (store rule). */
const MAX_FORK_NAME = 100

/** D52/D79: "<name> (fork)", within the store's 100-character session name limit. */
function forkName(name: string): string {
  const fork = `${name} (fork)`
  return fork.length <= MAX_FORK_NAME ? fork : `${name.slice(0, MAX_FORK_NAME - 7)} (fork)`
}

/** The fork operations of one session. */
export interface ForkCapability {
  /** D52: a new session on a copy of this session's conversation (same folder, group, args and worktree). */
  readonly forkSession: (id: Id) => Promise<Session>
}

/** Builds the fork capability. */
export function createFork(context: SessionControllerContext, startup: StartupCapability): ForkCapability {
  const { store, runtime, notice, runOpencode, startState, findSession } = context

  /** Best effort: deletes the OpenCode conversation an import created when no SessionDeck session ended up using it. */
  async function deleteOrphanCopy(id: string): Promise<void> {
    try {
      await runOpencode(['session', 'delete', id])
    } catch {
      // Already gone or the CLI is unavailable: nothing more to do, the user can delete it in OpenCode.
    }
  }

  /**
   * D79: OpenCode has no true fork, so this is a COPY: export the conversation, import the JSON as a new OpenCode
   * session, then create the SessionDeck session on that new id (it resumes with `-s`, so it opens on the copy). Steps
   * that cannot be taken back are ordered so a failure leaves nothing behind: the SessionDeck session is created
   * last, and removed again if it cannot start. The temp file is always deleted (in a finally).
   */
  async function copyOpencodeSession(parent: Session): Promise<Session> {
    const sourceId = parent.opencodeSessionId
    if (sourceId === undefined) {
      throw new Error('Nothing to fork yet: this OpenCode session has no saved conversation. Send it a prompt first.')
    }
    validateCwd(parent.cwd)

    let exported: string
    try {
      exported = await runOpencode(['session', 'export', sourceId])
    } catch (error) {
      throw new Error(`Could not copy the OpenCode conversation: ${errorMessage(error)}`)
    }
    if (!isSessionExport(exported)) {
      throw new Error('Could not copy the OpenCode conversation: the CLI did not print session JSON.')
    }

    // Import keeps the ids of what it reads: without fresh ids it says "Session already exists" (or fails).
    const remapped = remapExportIds(exported)
    const file = await writeForkFile(remapped.json)
    let copyId: string | null
    try {
      const before = await listOpencodeSessions(runOpencode, parent.cwd)
      let output: string
      try {
        // In the session's own folder: a copy belongs to that project, and import takes the project from its folder.
        output = await runOpencode(['session', 'import', file.path], parent.cwd)
      } catch (error) {
        throw new Error(`Could not copy the OpenCode conversation: ${errorMessage(error)}`)
      }
      copyId = parseImportedSessionId(output)
      if (copyId === null && remapped.sessionId !== null && output.includes(remapped.sessionId)) copyId = remapped.sessionId
      if (copyId === null) {
        // Import does not always say which id it created: the one new row of this folder's list is the copy.
        copyId = pickNewSessionId(before, await listOpencodeSessions(runOpencode, parent.cwd), parent.cwd)
      }
    } finally {
      await file.cleanup()
    }
    if (copyId === null) {
      // The id we generated for the copy is ours alone: remove it if the import did create it (best effort).
      if (remapped.sessionId !== null) await deleteOrphanCopy(remapped.sessionId)
      throw new Error('OpenCode imported the conversation but did not say which new session it is, so no session was added.')
    }

    const session = store.createSession({
      cwd: parent.cwd,
      name: forkName(parent.name),
      groupId: parent.groupId,
      statusId: null,
      claudeArgs: [],
      agent: 'opencode',
      ...(parent.model !== undefined ? { model: parent.model } : {}),
      ...(parent.opencodePermissions !== undefined ? { opencodePermissions: parent.opencodePermissions } : {}),
      ...(parent.worktreeId !== undefined ? { worktreeId: parent.worktreeId } : {})
    })
    try {
      // Stored BEFORE the start: `-s <copyId>` is what opens the copy instead of a fresh conversation.
      store.setOpencodeSessionId(session.id, copyId)
      startup.startSession(findSession(session.id) ?? session, 'resume')
    } catch (error) {
      store.removeSession(session.id)
      startState.delete(session.id)
      runtime.forget(session.id)
      await deleteOrphanCopy(copyId)
      throw error
    }
    notice(`Copied "${parent.name}" into "${session.name}": an OpenCode copy of the conversation, not a true fork.`)
    return findSession(session.id) ?? session
  }

  return {
    async forkSession(id: Id): Promise<Session> {
      const parent = findSession(id)
      if (!parent) throw new Error(`Unknown session: ${id}`)
      if (parent.agent === 'shell') throw new Error('Shell sessions cannot be forked.')
      // D81: Cursor has no fork/export of a conversation that we can drive yet.
      if (parent.agent === 'cursor') throw new Error('Forking a Cursor session is not supported yet')
      if (parent.agent === 'opencode') return copyOpencodeSession(parent)
      if (parent.claudeSessionId === undefined) {
        throw new Error('Nothing to fork yet: this session has no saved conversation. Send it a prompt first.')
      }
      if (!transcriptExists(parent.claudeSessionId)) {
        throw new Error('Nothing to fork yet: this session has no saved conversation. Send it a prompt first.')
      }
      validateCwd(parent.cwd)
      const session = store.createSession({
        cwd: parent.cwd,
        name: forkName(parent.name),
        groupId: parent.groupId,
        statusId: null,
        claudeArgs: [...parent.claudeArgs],
        agent: 'claude',
        ...(parent.worktreeId !== undefined ? { worktreeId: parent.worktreeId } : {})
      })
      try {
        startup.startSession(session, 'new', parent.claudeSessionId)
      } catch (error) {
        store.removeSession(session.id)
        startState.delete(session.id)
        runtime.forget(session.id)
        throw error
      }
      return findSession(session.id) ?? session
    },
  }
}