// Office Setup screen: the fixtures the editor-logic tests share (a settings file, a custom role, a repo's
// commands, an exported config and the D120 state), so every suite builds the same drafts and the round-trip
// checks compare the same fields.

import type {
  OfficeConfigExport,
  OfficeCustomRole,
  OfficeRepoCommands,
  OfficeSettingsFile
} from '../../../shared/officeTypes'
import { defaultOfficeSettingsFile } from '../../../shared/officeWorkflow'
import { autoFlowOn, autoLandOn, landMode, maxParallelDevelopers } from './workflow'

export function makeSettings(overrides: Partial<OfficeSettingsFile> = {}): OfficeSettingsFile {
  return { ...defaultOfficeSettingsFile(), ...overrides }
}

export function makeCustomRole(id: OfficeCustomRole['id'], overrides: Partial<OfficeCustomRole> = {}): OfficeCustomRole {
  return {
    id,
    title: 'Quality Adviser',
    summary: '',
    systemPrompt: '',
    hubFolder: id,
    mayAsk: ['techlead'],
    ...overrides
  }
}

/**
 * D120: a settings file written before D120 existed: it has none of the new keys, so every reader must apply the
 * defaults (auto flow on, merge, no auto-land, no cap, no repo commands, Jira off, no auto-continue).
 */
export function oldSettings(): OfficeSettingsFile {
  const base = defaultOfficeSettingsFile()
  return {
    hubRoot: base.hubRoot,
    questionHubPath: base.questionHubPath,
    model: base.model,
    developer: base.developer,
    templates: base.templates,
    customRoles: base.customRoles,
    workflow: {
      intake: base.workflow.intake,
      testBeforeDone: base.workflow.testBeforeDone,
      disabledRoles: base.workflow.disabledRoles,
      routing: base.workflow.routing,
      reviewer: base.workflow.reviewer,
      approvePlan: base.workflow.approvePlan,
      reviewBeforeLand: base.workflow.reviewBeforeLand
    },
    repoIds: base.repoIds,
    reportSound: base.reportSound,
    remoteAnswers: base.remoteAnswers,
    budget: base.budget,
    cleanupDevelopers: base.cleanupDevelopers,
    workflowPrompt: base.workflowPrompt
  }
}

export function makeRepoCommands(overrides: Partial<OfficeRepoCommands> = {}): OfficeRepoCommands {
  return { test: '', build: '', setup: '', copyFiles: [], ...overrides }
}

/** Every D120 field of one draft, for the round-trip checks. */
export function d120State(settings: OfficeSettingsFile): Record<string, unknown> {
  return {
    autoFlow: autoFlowOn(settings),
    landMode: landMode(settings),
    autoLand: autoLandOn(settings),
    maxParallelDevelopers: maxParallelDevelopers(settings),
    repoCommands: settings.repoCommands,
    jiraGuide: settings.jiraGuide,
    recovery: settings.recovery
  }
}

/** D106: an exported config whose fields are easy to tell apart from the current settings. */
export function makeExport(overrides: Partial<OfficeConfigExport> = {}): OfficeConfigExport {
  return {
    kind: 'sessiondeck-office-config',
    version: 1,
    exportedAt: 1000,
    templates: { ba: { title: 'Business Analyst (QA)' } },
    customRoles: [makeCustomRole('custom-qa', { title: 'Quality Adviser' })],
    workflow: {
      ...defaultOfficeSettingsFile().workflow,
      intake: ['sa'],
      testBeforeDone: true,
      reviewer: 'ba'
    },
    workflowPrompt: 'Mine: {{TASK_TITLE}}',
    developer: { model: 'opencode-go/deepseek-v4.1-flash', extraInstructions: 'Keep it small.', agent: 'opencode' },
    ...overrides
  }
}
