// Office mode: the fixtures the Office logic tests share — a question, a task and an Office session.

import type { OfficeQuestion, OfficeTaskStatus } from '../../../shared/officeTypes'
import type { Session } from '../../../shared/types'
import type { OfficeTask } from '../officeContract'

export function question(partial: Partial<OfficeQuestion> & Pick<OfficeQuestion, 'id' | 'status' | 'createdAt'>): OfficeQuestion {
  return { task: 't-1', askedBy: 'techlead', text: partial.id, context: '', ...partial }
}

export function task(partial: Partial<OfficeTask> & Pick<OfficeTask, 'id' | 'title'> & { readonly status: OfficeTaskStatus }): OfficeTask {
  return { description: 'Do it.', notes: [], createdAt: 1, updatedAt: 1, origin: 'user', ...partial }
}

export function officeSession(
  partial: Partial<Session> & Pick<Session, 'id' | 'name'> & { readonly createdAt: number }
): Session {
  return { cwd: 'C:\\work', groupId: null, statusId: null, order: 0, claudeArgs: [], ...partial }
}
