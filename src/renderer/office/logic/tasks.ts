// Office mode (D101): the task tree.
// The sub-tasks the Tech Lead made for a parent task and the tasks the person submitted.
// Pure renderer logic: no React, no IO.

import type { OfficeTaskView } from '../../../shared/officeTypes'

/** The sub-tasks the Tech Lead made for one parent task, in the snapshot's order (newest first). */
export function childTasks(
  tasks: readonly OfficeTaskView[],
  parentId: string
): readonly OfficeTaskView[] {
  return tasks.filter((task) => task.parentId === parentId)
}

/** The tasks the person submitted: everything that is not a sub-task of another task. */
export function topLevelTasks(tasks: readonly OfficeTaskView[]): readonly OfficeTaskView[] {
  return tasks.filter((task) => task.parentId === undefined)
}
