// Office task tests: the stored shape every task rule suite starts from (D101-D106).
// A plain task and the file that holds it, so the suites cannot drift apart.

import type { OfficeTask } from '../officeContract'

export function task(extra: Partial<OfficeTask> = {}): OfficeTask {
  return {
    id: 't1',
    title: 'task 1',
    description: 'do it',
    status: 'planning',
    notes: [],
    createdAt: 1,
    updatedAt: 1,
    origin: 'user',
    ...extra
  }
}

export const file = (tasks: unknown[]): unknown => ({ version: 1, tasks })
