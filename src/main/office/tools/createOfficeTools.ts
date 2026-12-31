// The Office MCP tools an Office session gets (D101, D102, D103, D116, D119, D120, D121): the list per role. The
// role decides the list, so a developer can never create tasks or read the questions, and an adviser never sees
// the task-control tools it has no business using.

import type { McpTool } from '../../jarvis/mcpProtocol'
import type { OfficeCaller, OfficeToolDeps } from '../officeContract'
import { askTool, handoffTool, nudgeTool } from './askTools'
import { assignDeveloperTool, assignTool } from './assignTools'
import { createDeveloperTool, listDevelopersTool, listReposTool } from './developerTools'
import { listQuestionsTool, raiseQuestionTool, withReviewTool } from './questionTools'
import { reportTool } from './reportTools'
import { requestTestTool, testReportTool } from './testTools'
import {
  createTaskTool,
  getTaskTool,
  listTasksTool,
  resumeTaskTool,
  setTaskStatusTool,
  submitPlanTool
} from './taskTools'

/**
 * The tools for one caller. The role decides the list, so a developer can never create tasks or read the questions,
 * and an adviser never sees task-control tools it has no business using.
 */
export function createOfficeTools(caller: OfficeCaller, deps: OfficeToolDeps): readonly McpTool[] {
  if (caller.role === 'developer') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      reportTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  if (caller.role === 'tester') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      reportTool(caller, deps),
      testReportTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  if (caller.role === 'techlead') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      createTaskTool(caller, deps),
      createDeveloperTool(caller, deps),
      submitPlanTool(caller, deps),
      listReposTool(caller, deps),
      listDevelopersTool(caller, deps),
      assignTool(caller, deps),
      assignDeveloperTool(caller, deps),
      requestTestTool(caller, deps),
      setTaskStatusTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  if (caller.role === 'pm') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      handoffTool(caller, deps),
      // D123: the 15-minute round nudges stuck work and may ask the person.
      nudgeTool(caller, deps),
      raiseQuestionTool(caller, deps),
      setTaskStatusTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  // D116: BA escalates unclear requirements to the Question hub (never asks the person in-session).
  if (caller.role === 'ba') {
    return withReviewTool(caller, deps, [
      askTool(caller, deps),
      listTasksTool(caller, deps),
      raiseQuestionTool(caller, deps),
      listQuestionsTool(caller, deps),
      resumeTaskTool(caller, deps),
      reportTool(caller, deps),
      getTaskTool(caller, deps)
    ])
  }

  // D119: every other adviser (sa, dba, custom roles) can own a task through a handoff and hand it back to the PM.
  return withReviewTool(caller, deps, [
    askTool(caller, deps),
    listTasksTool(caller, deps),
    reportTool(caller, deps),
    getTaskTool(caller, deps)
  ])
}
