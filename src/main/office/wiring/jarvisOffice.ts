// Office mode (D109): the rest of the Office screen Jarvis controls — the state, the settings, the roles
// and the team (D105: Fresh starts a new conversation, Reset destroys the adviser sessions only).

import type { OfficeWiringContext } from './context'
import { isAdvisorRole, isCustomRole, isOfficeRole } from '../../../shared/officeTypes'
import type { OfficeAdvisorRole } from '../../../shared/officeTypes'
import { assertNonEmptyString } from '../../app/ipcValidation'
import type { OfficeJarvisApi } from '../officeContract'
import { asDeveloperAgent, plainError, validateDeveloperConfig } from '../officeWiringLogic'
import { asRoleFields, mergeSettingsPatch, onOff, sameJson } from './rules'

export type JarvisOfficeApi = Pick<

  OfficeJarvisApi,

  'getState' | 'getSettings' | 'updateSettings' | 'setRole' | 'resetRole' | 'startTeam' | 'resetTeam' |

  'freshAdvisor' | 'createDeveloper' | 'setDeveloperConfig' | 'cleanupDeveloper'

>

export interface CreateJarvisOfficeDeps extends Pick<OfficeWiringContext, 'adviserLine' | 'buildSnapshot' | 'cleanupDeveloper' | 'createDeveloperWithSetup' | 'freshAdvisor' | 'maybeAutoStartBacklog' | 'readDeveloperConfigs' | 'readSettings' | 'reportError' | 'requireOfficeRepo' | 'resetAdvisors' | 'resolveDeveloper' | 'saveSettings' | 'service' | 'setDeveloperConfig' | 'taskCounts' | 'template'> {}

export function createJarvisOffice(ctx: CreateJarvisOfficeDeps): JarvisOfficeApi {

  const {
    adviserLine,
    buildSnapshot,
    cleanupDeveloper,
    createDeveloperWithSetup,
    freshAdvisor,
    maybeAutoStartBacklog,
    readDeveloperConfigs,
    readSettings,
    reportError,
    requireOfficeRepo,
    resetAdvisors,
    resolveDeveloper,
    saveSettings,
    service,
    setDeveloperConfig,
    taskCounts,
    template
  } = ctx

  const jarvisOfficeApi: JarvisOfficeApi = {

    // ---- D109: the rest of the Office screen --------------------------------------------------------------------
    async getState() {
      const snapshot = await buildSnapshot()
      const settings = snapshot.settings
      const lines: string[] = ['Office state', 'Advisers:']
      for (const advisor of snapshot.advisors) lines.push(adviserLine(advisor))

      lines.push('Developers:')
      if (snapshot.developers.length === 0) lines.push('- none')
      for (const developer of snapshot.developers) {
        const task =
          developer.taskId === undefined
            ? undefined
            : snapshot.tasks.find((candidate) => candidate.id === developer.taskId)
        lines.push(
          `- ${developer.name} [${developer.sessionId}]: agent ${developer.agent ?? 'claude'}, ${developer.state}${
            task !== undefined ? `, task ${task.id}: ${task.title}` : ''
          }`
        )
      }

      lines.push(`Tasks: ${taskCounts(snapshot.tasks)}`)
      lines.push(
        `Repos: ${
          snapshot.repos.length === 0
            ? 'none'
            : snapshot.repos.map((repo) => `${repo.name} (${repo.path})`).join(', ')
        }`
      )
      lines.push(`Open questions: ${String(snapshot.questions.filter((question) => question.status === 'open').length)}`)

      lines.push('Errors (newest 3):')
      if (snapshot.errors.length === 0) lines.push('- none')
      for (const error of snapshot.errors.slice(0, 3)) lines.push(`- ${error.where}: ${error.message}`)

      const remote = snapshot.remote
      const remoteState = remote.enabled
        ? `on — ${remote.urls.length > 0 ? remote.urls.join(', ') : 'starting'}${
            remote.error !== undefined ? ` (${remote.error})` : ''
          }`
        : 'off'
      lines.push(`Phone page: ${remoteState}`)
      lines.push(
        `Budgets: $${settings.budget.perTaskUsd.toFixed(2)} per task, $${settings.budget.perDayUsd.toFixed(2)} per day`
      )

      const workflow = settings.workflow
      const roleTitles = (roles: readonly OfficeAdvisorRole[]): string =>
        roles.length > 0 ? roles.map((role) => template(role).title).join(', ') : 'none'
      lines.push(
        `Workflow: approve plan ${onOff(workflow.approvePlan)}, test gate ${onOff(
          workflow.testBeforeDone
        )}, review before merge ${onOff(workflow.reviewBeforeLand)}, reviewer ${
          workflow.reviewer === '' ? 'none' : template(workflow.reviewer).title
        }, always consult ${roleTitles(workflow.intake)}, advisers off ${roleTitles(workflow.disabledRoles)}`
      )
      return lines.join('\n')
    },

    async getSettings() {
      return JSON.stringify(readSettings(), null, 2)
    },

    async updateSettings(patch) {
      const current = readSettings()
      const known: Record<string, unknown> = { ...current }
      const unknown = Object.keys(patch).filter((key) => !Object.hasOwn(known, key))
      if (unknown.length > 0) throw new Error(`Unknown Office settings keys: ${unknown.join(', ')}.`)
      const saved = await saveSettings(mergeSettingsPatch(current, patch))
      const before: Record<string, unknown> = { ...current }
      const after: Record<string, unknown> = { ...saved }
      const changed = Object.keys(patch).filter((key) => !sameJson(before[key], after[key]))
      if (changed.length === 0) return 'Nothing changed.'
      return `Saved: ${changed.join(', ')}.`
    },

    async setRole(rawRole, fields) {
      const wanted = rawRole.trim()
      if (!isOfficeRole(wanted)) {
        throw new Error(`Unknown role "${wanted}": use a built-in role id or a custom-... id.`)
      }
      const changes = asRoleFields(fields)
      if (wanted === 'developer' && ('agent' in changes || 'model' in changes)) {
        throw new Error(
          'The Developer agent and model are in the Developer settings: use updateSettings with "developer".'
        )
      }
      const settings = readSettings()

      if (isCustomRole(wanted)) {
        const existing = settings.customRoles.find((candidate) => candidate.id === wanted)
        if (existing === undefined) {
          if (typeof changes.title !== 'string' || changes.title.trim() === '') {
            throw new Error('A new custom role needs a title.')
          }
          const created: Record<string, unknown> = {
            id: wanted,
            title: changes.title,
            summary: changes.summary ?? '',
            systemPrompt: changes.systemPrompt ?? '',
            hubFolder: changes.hubFolder ?? wanted,
            mayAsk: changes.mayAsk ?? ['techlead'],
            ...(changes.agent !== undefined ? { agent: changes.agent } : {}),
            ...(changes.model !== undefined ? { model: changes.model } : {})
          }
          await saveSettings({ ...settings, customRoles: [...settings.customRoles, created] })
          return `Created custom role "${String(changes.title)}" (${wanted}).`
        }
        const next: Record<string, unknown> = { ...existing, ...changes }
        if (sameJson(existing, next)) return 'Nothing changed.'
        await saveSettings({
          ...settings,
          customRoles: settings.customRoles.map((candidate) => (candidate.id === wanted ? next : candidate))
        })
        return `Updated custom role "${existing.title}": ${Object.keys(changes).join(', ')}.`
      }

      const before = settings.templates[wanted]
      const next: Record<string, unknown> = { ...(before ?? {}), ...changes }
      if (sameJson(before ?? {}, next)) return 'Nothing changed.'
      await saveSettings({ ...settings, templates: { ...settings.templates, [wanted]: next } })
      return `Updated ${template(wanted).title}: ${Object.keys(changes).join(', ')}.`
    },

    async resetRole(rawRole) {
      const wanted = rawRole.trim()
      if (!isOfficeRole(wanted)) {
        throw new Error(`Unknown role "${wanted}": use a built-in role id or a custom-... id.`)
      }
      const settings = readSettings()

      if (isCustomRole(wanted)) {
        const existing = settings.customRoles.find((candidate) => candidate.id === wanted)
        if (existing === undefined) throw new Error(`There is no custom role "${wanted}".`)
        const workflow = {
          ...settings.workflow,
          intake: settings.workflow.intake.filter((role) => role !== wanted),
          routing: settings.workflow.routing.filter((rule) => rule.role !== wanted),
          reviewer: settings.workflow.reviewer === wanted ? ('' as const) : settings.workflow.reviewer
        }
        await saveSettings({
          ...settings,
          customRoles: settings.customRoles.filter((candidate) => candidate.id !== wanted),
          workflow
        })
        return `Deleted custom role "${existing.title}".`
      }

      if (settings.templates[wanted] === undefined) return 'Nothing to reset.'
      const title = template(wanted).title
      const templates = { ...settings.templates }
      delete templates[wanted]
      await saveSettings({ ...settings, templates })
      return `Reset ${title} to the default template.`
    },

    async startTeam() {
      await service.ensureAllAdvisors()
      // D145: a clear board with backlog work starts the next item when Auto-start backlog is on.
      await maybeAutoStartBacklog()
      const snapshot = await buildSnapshot()
      const lines = snapshot.advisors.map(
        (advisor) => `${advisor.title} (${advisor.role}): ${advisor.session?.state ?? 'no session'}`
      )
      return ['Advisers:', ...lines].join('\n')
    },

    async resetTeam() {
      await resetAdvisors()
      return 'All adviser sessions were removed. Developers were not changed.'
    },

    async freshAdvisor(rawRole) {
      const wanted = rawRole.trim()
      if (!isAdvisorRole(wanted)) throw new Error('That role is not an active adviser.')
      try {
        await freshAdvisor(wanted)
      } catch (error) {
        // A fresh conversation that could not start is the person's business: the banner keeps it after the toast.
        reportError('Fresh adviser', error)
        throw plainError(error)
      }
      return `Started a fresh conversation for ${template(wanted).title}.`
    },

    async createDeveloper(name, repo, agent) {
      const wantedName = assertNonEmptyString(name, 'developer name', 60)
      const repoMatch = repo === undefined || repo.trim() === '' ? undefined : requireOfficeRepo(repo)
      const wantedAgent = asDeveloperAgent(agent)
      const created = await createDeveloperWithSetup({
        name: wantedName,
        ...(repoMatch !== undefined ? { repoId: repoMatch.id } : {}),
        ...(wantedAgent !== undefined ? { agent: wantedAgent } : {})
      })
      const where = repoMatch === undefined ? '' : ` in a worktree of ${repoMatch.name}`
      return `Developer "${created.name}" started${where} (${created.id}).`
    },

    async setDeveloperConfig(developer, config) {
      const found = resolveDeveloper(developer)
      // A field Jarvis leaves out keeps its current value: setting only the model must not wipe the instructions.
      const current = readDeveloperConfigs().get(found.sessionId)
      const merged =
        config === null
          ? null
          : {
              model: config.model ?? current?.model ?? '',
              extraInstructions: config.extraInstructions ?? current?.extraInstructions ?? ''
            }
      await setDeveloperConfig(found.sessionId, merged === null ? null : validateDeveloperConfig(merged))
      return config === null
        ? `Settings reset to the Developer settings for ${found.name}.`
        : `Settings saved for ${found.name}.`
    },

    async cleanupDeveloper(developer) {
      const found = resolveDeveloper(developer)
      await cleanupDeveloper(found.sessionId)
      return `Closed developer ${found.name}.`
    },


  }

  return jarvisOfficeApi

}
