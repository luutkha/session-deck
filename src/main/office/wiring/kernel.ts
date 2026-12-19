// Office mode (D101): the base layer of the wiring — the Office folder, the settings, the activity log, the
// roles and their templates, the repos, the developer settings and the knowledge hubs (D102, D109).

import type { OfficeWiringContext } from './context'
import { dirname } from 'node:path'
import { isOfficeRole } from '../../../shared/officeTypes'
import type { OfficeActivityEntry, OfficeAdvisorRole, OfficeDeveloperAgent, OfficeDeveloperConfig, OfficeRepoView, OfficeRole, OfficeSettingsFile, OfficeTaskTemplate } from '../../../shared/officeTypes'
import { activeAdvisorRoles } from '../../../shared/officeWorkflow'
import type { Session } from '../../../shared/types'
import { resolveTemplate } from '../../../shared/officeTemplates'
import { createKnowledgeHub } from '../knowledgeHub'
import { createActivityLog } from '../officeActivity'
import { createOfficeSettingsStore, parseDevelopersFile, parseTaskTemplates, serializeDevelopersFile, serializeTaskTemplates } from '../officeWiringLogic'

export interface CreateKernelDeps extends Pick<OfficeWiringContext, 'deps' | 'io' | 'pushNow'> {}

export interface CreateKernelCapability extends Pick<OfficeWiringContext, 'officeDir' | 'tasksPath' | 'questionsPath' | 'developersPath' | 'knowledgePath' | 'templatesPath' | 'reportsDir' | 'briefsDir' | 'reviewsDir' | 'activityDir' | 'releaseNotesDir' | 'defaultHubRoot' | 'workspaceDir' | 'remotePath' | 'budgetStatePath' | 'settingsStore' | 'readSettings' | 'activity' | 'addActivity' | 'addFlow' | 'template' | 'titleOf' | 'advisorRoles' | 'availableRepos' | 'officeRepos' | 'findOfficeRepo' | 'requireOfficeRepo' | 'readDeveloperConfigs' | 'writeDeveloperConfigs' | 'readTemplates' | 'writeTemplates' | 'officeAgentOf' | 'knowledgeHub' | 'mkdirFor' | 'seedNewOffice'> {}

export function createKernel(ctx: CreateKernelDeps): CreateKernelCapability {

  const {
    deps,
    io,
    pushNow
  } = ctx

  const officeDir = io.join(deps.userDataDir, 'office')
  const tasksPath = io.join(officeDir, 'tasks.json')
  const questionsPath = io.join(officeDir, 'questions.json')
  const developersPath = io.join(officeDir, 'developers.json')
  const knowledgePath = io.join(officeDir, 'knowledge.json')
  const templatesPath = io.join(officeDir, 'templates.json')
  const reportsDir = io.join(officeDir, 'reports')
  const briefsDir = io.join(officeDir, 'briefs')
  const reviewsDir = io.join(officeDir, 'reviews')
  const activityDir = io.join(officeDir, 'activity')
  const releaseNotesDir = io.join(officeDir, 'release-notes')
  const defaultHubRoot = io.join(officeDir, 'hubs')
  const workspaceDir = io.join(officeDir, 'workspace')
  /** D104: the phone page's token, kept so a bookmarked link stays valid across restarts. */
  const remotePath = io.join(officeDir, 'remote.json')
  /** D120: the day-cap override the person gave with Continue, so a restart keeps today's raise. */
  const budgetStatePath = io.join(officeDir, 'budget-state.json')

  const settingsStore = createOfficeSettingsStore({
    officeDir,
    configPath: io.join(officeDir, 'config.json'),
    readFileSync: io.readFileSync,
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    onError: (error) => deps.onError('office settings', error)
  })
  const readSettings = (): OfficeSettingsFile => settingsStore.read()

  // ---- D120: per-task activity log (tool calls, prompts, answers, the app's moves) ---------------------------------
  const activity = createActivityLog({
    dir: activityDir,
    join: io.join,
    mkdir: io.mkdir,
    // The wiring's io reads a missing file as null; the activity log expects undefined.
    readFile: async (path) => (await io.readFile(path)) ?? undefined,
    appendFile: async (path, text) => {
      const existing = await io.readFile(path)
      await io.writeFile(path, `${existing ?? ''}${text}`)
    },
    writeFile: io.writeFile,
    // No task is pruned inside the wiring today; an empty file is the safe equivalent if one ever is.
    remove: (path) => io.writeFile(path, '')
  })

  /** A log line is never worth failing a tool call: a write that fails only reaches the banner. */
  const addActivity = (entry: OfficeActivityEntry): void => {
    void activity.append(entry).catch((error: unknown) => deps.onError('office activity', error))
  }

  /** D120: an app move in the task's story ("Office sent it to the Tester"). */
  const addFlow = (taskId: string, text: string): void => {
    addActivity({ at: io.now(), taskId, actor: 'Office', kind: 'flow', text })
  }

  const template = (role: OfficeRole): ReturnType<typeof resolveTemplate> => {
    const settings = readSettings()
    return resolveTemplate(role, {
      hubRoot: settings.hubRoot,
      questionHubPath: settings.questionHubPath,
      templates: settings.templates,
      customRoles: settings.customRoles
    })
  }

  /** D109: a role's title for Import's change lines (an id the settings no longer know reads as itself). */
  const titleOf = (role: string): string => (isOfficeRole(role) ? template(role).title : role)

  /** D102: the workflow decides which advisers exist; every Office surface lists exactly these, in this order. */
  const advisorRoles = (): readonly OfficeAdvisorRole[] => activeAdvisorRoles(readSettings())

  // ---- repos ------------------------------------------------------------------------------------------------------
  /** Every repo SessionDeck knows (Code mode's list), as the person sees it in the repo pickers. */
  const availableRepos = (): readonly OfficeRepoView[] =>
    (deps.store.get().repos ?? []).map((repo) => ({ id: repo.id, name: repo.name, path: repo.path }))

  /** The office repos: settings.repoIds that still exist, in the settings order (a repo removed from Code drops out). */
  const officeRepos = (): readonly OfficeRepoView[] => {
    const repos = availableRepos()
    return readSettings().repoIds.flatMap((id) => {
      const repo = repos.find((candidate) => candidate.id === id)
      return repo === undefined ? [] : [repo]
    })
  }

  /** D109: a repo by id or case-insensitive name; Jarvis cannot be expected to remember opaque ids. */
  const findOfficeRepo = (reference: string): OfficeRepoView | undefined => {
    const wanted = reference.trim()
    return officeRepos().find(
      (candidate) => candidate.id === wanted || candidate.name.trim().toLowerCase() === wanted.toLowerCase()
    )
  }

  const requireOfficeRepo = (reference: string): OfficeRepoView => {
    const repo = findOfficeRepo(reference)
    if (repo === undefined) throw new Error('That repository is not one of the office repos.')
    return repo
  }

  // ---- D102: per-developer settings (<userData>/office/developers.json) --------------------------------------------
  /** Parsed on every use: a Developer settings save applies to the next launch, not to the next app start. */
  const readDeveloperConfigs = (): ReadonlyMap<string, OfficeDeveloperConfig> => {
    try {
      const text = io.readFileSync(developersPath)
      return text === null ? new Map() : parseDevelopersFile(JSON.parse(text))
    } catch (error) {
      deps.onError('office developers', error)
      return new Map()
    }
  }

  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  let developerWrites: Promise<void> = Promise.resolve()
  const writeDeveloperConfigs = (developers: ReadonlyMap<string, OfficeDeveloperConfig>): Promise<void> => {
    const text = serializeDevelopersFile(developers)
    const run = developerWrites.then(async () => {
      await io.mkdir(officeDir)
      await io.writeFile(developersPath, text)
    })
    developerWrites = run.catch(() => undefined)
    return run
  }

  // ---- D105: saved task templates (<userData>/office/templates.json) ------------------------------------------------
  /** Parsed on every use, like the settings: a template saved now is on the next snapshot. A broken file is empty. */
  const readTemplates = (): readonly OfficeTaskTemplate[] => {
    try {
      const text = io.readFileSync(templatesPath)
      return text === null ? [] : parseTaskTemplates(JSON.parse(text))
    } catch (error) {
      deps.onError('office templates', error)
      return []
    }
  }

  /** Writes are chained, so two quick saves cannot interleave their file writes. */
  let templateWrites: Promise<void> = Promise.resolve()
  const writeTemplates = (templates: readonly OfficeTaskTemplate[]): Promise<void> => {
    const text = serializeTaskTemplates(templates)
    const run = templateWrites.then(async () => {
      await io.mkdir(officeDir)
      await io.writeFile(templatesPath, text)
      // Templates live outside the task store, so nothing else would tell the window about the change.
      pushNow()
    })
    templateWrites = run.catch(() => undefined)
    return run
  }

  /**
   * D106-D108: the Office agent a stored session runs on. A stored value outside the Office agents (or none at all)
   * reads as Claude, so a session saved before D106 still starts as it did.
   */
  const officeAgentOf = (session: { readonly agent?: Session['agent'] }): OfficeDeveloperAgent =>
    session.agent === 'opencode' || session.agent === 'cursor' ? session.agent : 'claude'


  const knowledgeHub = createKnowledgeHub({
    defaultRoot: defaultHubRoot,
    getConfig: () => ({ hubRoot: readSettings().hubRoot }),
    fs: {
      mkdir: (path) => io.mkdir(path),
      readFile: (path) => io.readFile(path),
      writeFile: (path, data) => io.writeFile(path, data),
      readdir: (path) => io.readdir(path)
    },
    join: io.join,
    resolve: io.resolve,
    sep: io.sep,
    onError: (message) => deps.onError('office knowledge hub', message)
  })

  const mkdirFor = (filePath: string): Promise<void> => io.mkdir(dirname(filePath))

  /**
   * D144: a brand-new office (no config.json and no tasks.json yet) starts from `deps.newOfficeSettings` (Economy
   * models). An office that already has either keeps what it has; a failed write keeps the defaults for this run.
   */
  const seedNewOffice = async (): Promise<void> => {
    if (deps.newOfficeSettings === undefined) return
    try {
      if (io.readFileSync(io.join(officeDir, 'config.json')) !== null || io.readFileSync(tasksPath) !== null) return
      await settingsStore.write(deps.newOfficeSettings())
    } catch (error) {
      deps.onError('office new settings', error)
    }
  }

  return {
    officeDir,
    tasksPath,
    questionsPath,
    developersPath,
    knowledgePath,
    templatesPath,
    reportsDir,
    briefsDir,
    reviewsDir,
    activityDir,
    releaseNotesDir,
    defaultHubRoot,
    workspaceDir,
    remotePath,
    budgetStatePath,
    settingsStore,
    readSettings,
    activity,
    addActivity,
    addFlow,
    template,
    titleOf,
    advisorRoles,
    availableRepos,
    officeRepos,
    findOfficeRepo,
    requireOfficeRepo,
    readDeveloperConfigs,
    writeDeveloperConfigs,
    readTemplates,
    writeTemplates,
    officeAgentOf,
    knowledgeHub,
    mkdirFor,
    seedNewOffice
  }

}
