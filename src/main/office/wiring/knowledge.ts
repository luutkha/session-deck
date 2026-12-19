// Office mode (D103): the knowledge builds — one folder scanned into every adviser's hub and the
// Developer's, so every adviser starts from what it needs.

import type { OfficeWiringContext } from './context'
import { basename, isAbsolute } from 'node:path'
import type { OfficeRole } from '../../../shared/officeTypes'
import { errorMessage } from '../../../shared/guards'
import type { OfficeKnowledgeApi } from '../officeContract'
import { buildKnowledgeInstruction } from '../officeKnowledge'
import type { KnowledgeTarget } from '../officeKnowledge'
import { sameFolder } from './rules'

export interface CreateKnowledgeDeps extends Pick<OfficeWiringContext, 'advisorRoles' | 'deps' | 'io' | 'knowledgeHub' | 'knowledgeStore' | 'template'> {}

export interface CreateKnowledgeCapability extends Pick<OfficeWiringContext, 'checkedBuildFolder' | 'knowledgeTargetFor' | 'startKnowledgeBuild' | 'finishKnowledgeBuild' | 'askJarvisToBuildKnowledge' | 'knowledgeApi'> {}

export function createKnowledge(ctx: CreateKnowledgeDeps): CreateKnowledgeCapability {

  const {
    advisorRoles,
    deps,
    io,
    knowledgeHub,
    knowledgeStore,
    template
  } = ctx

  // ---- D103: knowledge builds (Jarvis scans one folder into every adviser's hub) -----------------------------------
  /** A build scans a real folder, named by a full path; anything else would send Jarvis to a folder we cannot vouch for. */
  const checkedBuildFolder = async (raw: string): Promise<string> => {
    const folder = raw.trim()
    if (!isAbsolute(folder) || !(await io.exists(folder))) throw new Error(`The folder ${folder} does not exist.`)
    return folder
  }

  /** One role's knowledge destination: every active adviser, and the Developer (its hub holds the coding conventions). */
  const knowledgeTargetFor = async (role: OfficeRole): Promise<KnowledgeTarget> => {
    const roleTemplate = template(role)
    return {
      role,
      title: roleTemplate.title,
      summary: roleTemplate.summary,
      hubPath: await knowledgeHub.ensure(roleTemplate.hubFolder)
    }
  }

  /**
   * D103: what Jarvis's office_build_knowledge calls. Every active adviser plus the Developer gets a hub: the notes are
   * written for each role's own questions, so each role starts from what it needs.
   */
  const startKnowledgeBuild = async (rawFolder: string): Promise<string> => {
    const folder = await checkedBuildFolder(rawFolder)
    const targets: KnowledgeTarget[] = []
    for (const role of advisorRoles()) targets.push(await knowledgeTargetFor(role))
    targets.push(await knowledgeTargetFor('developer'))
    // Marked building only once every hub exists: a failed hub must not leave a build on the screen that never ran.
    await knowledgeStore.start(folder)
    return buildKnowledgeInstruction({ folder, targets })
  }

  /** D103: what Jarvis's office_knowledge_done calls; the notice names the folder so the person knows what is ready. */
  const finishKnowledgeBuild = async (rawFolder: string, summary: string): Promise<string> => {
    const recorded = await knowledgeStore.finish(rawFolder, summary)
    deps.notify('Office: knowledge ready', basename(recorded.folder))
    return 'Recorded. The advisers will read the new notes from their INDEX.md.'
  }

  /**
   * D103: the Build knowledge button and IPC. It only asks Jarvis to run the build: office_build_knowledge marks the
   * folder building when Jarvis starts, so a request that never reaches Jarvis leaves no false "building" on screen.
   */
  const askJarvisToBuildKnowledge = async (folder: string): Promise<void> => {
    const entries = await knowledgeStore.list()
    if (entries.some((entry) => entry.status === 'building' && sameFolder(entry.folder, folder))) {
      throw new Error('Jarvis is already building the knowledge for this folder.')
    }
    const checked = await checkedBuildFolder(folder)
    try {
      await deps.askJarvis(
        `Build the Office knowledge from ${checked}: call office_build_knowledge with that folder and follow its instructions, then call office_knowledge_done.`
      )
    } catch (error) {
      throw new Error(`Could not reach Jarvis: ${errorMessage(error)}`)
    }
  }

  const knowledgeApi: OfficeKnowledgeApi = {
    startBuild: (folder) => startKnowledgeBuild(folder),
    finishBuild: (folder, summary) => finishKnowledgeBuild(folder, summary)
  }

  return {
    checkedBuildFolder,
    knowledgeTargetFor,
    startKnowledgeBuild,
    finishKnowledgeBuild,
    askJarvisToBuildKnowledge,
    knowledgeApi
  }

}
