// Office mode (D105): the content Jarvis controls — the repos, the templates, the priority, the report, the
// release notes and the config export/import (D106).

import type { OfficeWiringContext } from './context'
import { basename, dirname, isAbsolute } from 'node:path'
import { MAX_PATH_LENGTH, assertNonEmptyString } from '../../app/ipcValidation'
import { applyConfigImport, buildConfigExport, describeConfigChanges, parseConfigImport } from '../officeConfigTransfer'
import type { OfficeJarvisApi } from '../officeContract'
import { asReleaseDays, asTaskPriority } from '../officeWiringLogic'
import { RELEASE_NOTES_TEXT_MAX } from './rules'

export type JarvisContentApi = Pick<

  OfficeJarvisApi,

  'addRepo' | 'removeRepo' | 'importIssues' | 'planFeedback' | 'setPriority' | 'readReport' |

  'saveTaskTemplate' | 'taskTemplates' | 'releaseNotes' | 'dismissErrors' | 'exportConfig' | 'importConfig'

>

export interface CreateJarvisContentDeps extends Pick<OfficeWiringContext, 'addRepo' | 'deleteTemplate' | 'findOfficeRepo' | 'importIssues' | 'io' | 'pushNow' | 'readReport' | 'readSettings' | 'readTemplates' | 'releaseNotes' | 'removeRepo' | 'requestPlanChanges' | 'requireOfficeRepo' | 'resolveTask' | 'saveSettings' | 'saveTemplate' | 'setErrors' | 'setTaskPriority' | 'titleOf'> {}

export function createJarvisContent(ctx: CreateJarvisContentDeps): JarvisContentApi {

  const {
    addRepo,
    deleteTemplate,
    findOfficeRepo,
    importIssues,
    io,
    pushNow,
    readReport,
    readSettings,
    readTemplates,
    releaseNotes,
    removeRepo,
    requestPlanChanges,
    requireOfficeRepo,
    resolveTask,
    saveSettings,
    saveTemplate,
    setErrors,
    setTaskPriority,
    titleOf
  } = ctx

  const jarvisContentApi: JarvisContentApi = {

    async addRepo(rawFolder) {
      const folder = assertNonEmptyString(rawFolder.trim(), 'folder', MAX_PATH_LENGTH)
      await addRepo(folder)
      // A repo list is settings, so nothing else would tell an open window about it.
      pushNow()
      return `Added ${basename(folder)} to the office repos.`
    },

    async removeRepo(reference) {
      const repo = requireOfficeRepo(reference)
      await removeRepo(repo.id)
      pushNow()
      return `Removed the repo ${repo.name}.`
    },

    async importIssues(reference) {
      const repo = requireOfficeRepo(reference)
      await importIssues(repo.id)
      return `Imported the GitHub issues of ${repo.name}.`
    },

    async planFeedback(reference, text) {
      const task = await resolveTask(reference)
      // Trimmed before the rule, so a field of spaces is refused as empty instead of sent as a feedback.
      const feedback = assertNonEmptyString(text.trim(), 'plan feedback', 4000)
      await requestPlanChanges(task.id, feedback)
      return `Feedback sent to the Tech Lead for task ${task.id}.`
    },

    async setPriority(reference, priority) {
      const task = await resolveTask(reference)
      const level = asTaskPriority(priority)
      await setTaskPriority(task.id, level)
      return `Task ${task.id}: priority ${String(level)}.`
    },

    async readReport(reference) {
      const task = await resolveTask(reference)
      return readReport(task.id)
    },

    async saveTaskTemplate(reference) {
      const task = await resolveTask(reference)
      await saveTemplate(task.id)
      return `Saved task ${task.id} as a task template.`
    },

    async taskTemplates(deleteId) {
      const wanted = deleteId?.trim() ?? ''
      if (wanted.length > 0) {
        if (!readTemplates().some((template) => template.id === wanted)) {
          throw new Error(`No task template with id ${wanted}.`)
        }
        await deleteTemplate(wanted)
        return `Deleted task template ${wanted}.`
      }
      const templates = readTemplates()
      if (templates.length === 0) return 'No task templates.'
      return templates
        .map((template) => {
          const repo = template.repoId === undefined ? undefined : findOfficeRepo(template.repoId)
          return `${template.id} ${template.title}${repo !== undefined ? ` (${repo.name})` : ''}`
        })
        .join('\n')
    },

    async releaseNotes(days) {
      const notes = await releaseNotes(asReleaseDays(days))
      const markdown =
        notes.markdown.length > RELEASE_NOTES_TEXT_MAX
          ? `${notes.markdown.slice(0, RELEASE_NOTES_TEXT_MAX)}\u2026`
          : notes.markdown
      return `Saved to ${notes.path} (${String(notes.taskCount)} ${
        notes.taskCount === 1 ? 'task' : 'tasks'
      }).\n\n${markdown}`
    },

    async dismissErrors() {
      setErrors([])
      pushNow()
      return 'Errors dismissed.'
    },

    async exportConfig(rawPath) {
      const file = assertNonEmptyString(rawPath.trim(), 'export path', MAX_PATH_LENGTH)
      if (!isAbsolute(file)) throw new Error('The export path must be absolute.')
      const folder = dirname(file)
      if (!(await io.exists(folder))) throw new Error(`The folder ${folder} does not exist.`)
      await io.writeFile(file, `${JSON.stringify(buildConfigExport(readSettings(), io.now()), null, 2)}\n`)
      return `Config saved to ${file}.`
    },

    async importConfig(rawPath, apply) {
      const file = assertNonEmptyString(rawPath.trim(), 'import path', MAX_PATH_LENGTH)
      const text = await io.readFile(file)
      if (text === null) throw new Error(`The file ${file} could not be read.`)
      let raw: unknown
      try {
        raw = JSON.parse(text) as unknown
      } catch {
        throw new Error(`The file ${file} is not valid JSON.`)
      }
      const config = parseConfigImport(raw)
      const current = readSettings()
      const lines = describeConfigChanges(current, config, titleOf)
      if (!apply) return lines.length > 0 ? lines.join('\n') : 'Nothing would change.'
      await saveSettings(applyConfigImport(current, config))
      return `Imported: ${lines.length > 0 ? lines.join('\n') : 'nothing changed.'}`
    }

  }

  return jarvisContentApi

}
