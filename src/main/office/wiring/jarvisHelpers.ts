// Office mode (D109): the small helpers Jarvis's own API reads — the developer it names, the adviser's row
// and the task counts of the board.

import type { OfficeWiringContext } from './context'
import type { OfficeSnapshot } from '../../../shared/officeTypes'
import type { OfficeDeveloperInfo } from '../officeContract'
import { findDeveloper } from '../officeWiringLogic'
import { TASK_STATUSES } from './rules'

export interface CreateJarvisHelpersDeps extends Pick<OfficeWiringContext, 'sessionsApi' | 'template'> {}

export interface CreateJarvisHelpersCapability extends Pick<OfficeWiringContext, 'resolveDeveloper' | 'adviserLine' | 'taskCounts'> {}

export function createJarvisHelpers(ctx: CreateJarvisHelpersDeps): CreateJarvisHelpersCapability {

  const {
    sessionsApi,
    template
  } = ctx

  /** D109: a developer by id or name, with the same rule the Tech Lead's own tools use. */
  const resolveDeveloper = (reference: string): OfficeDeveloperInfo => {
    const developer = findDeveloper(sessionsApi.developers(), reference)
    if (developer === undefined) throw new Error(`No developer matches "${reference.trim()}".`)
    return developer
  }

  /** D109: one adviser's row in getState: what it is, what it runs on and what its session does now. */
  const adviserLine = (advisor: OfficeSnapshot['advisors'][number]): string => {
    const model = template(advisor.role).model
    return `- ${advisor.title} [${advisor.role}]: agent ${advisor.agent ?? 'claude'}, model ${
      model === '' ? 'default' : model
    }, ${advisor.session?.state ?? 'no session'}`
  }

  /** D109: the task counts of getState, zero included, so a missing status is never ambiguous. */
  const taskCounts = (tasks: OfficeSnapshot['tasks']): string =>
    TASK_STATUSES.map((status) => `${status} ${String(tasks.filter((task) => task.status === status).length)}`).join(
      ', '
    )


  return {
    resolveDeveloper,
    adviserLine,
    taskCounts
  }

}
