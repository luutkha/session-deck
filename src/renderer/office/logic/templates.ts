// Office mode (D105): the New task form's templates.
// What "From template" fills into the form (the repo only when it still exists).
// Pure renderer logic: no React, no IO.

import type { OfficeTaskPriority, OfficeTaskTemplate } from '../../../shared/officeTypes'

/** D105: what "From template" fills into the New task form (the repo only when it still exists). */
export interface OfficeTaskFormValues {
  readonly title: string
  readonly description: string
  readonly repoId: string | null
  readonly priority: OfficeTaskPriority
}

export function applyTemplate(
  template: OfficeTaskTemplate,
  repoIds: readonly string[]
): OfficeTaskFormValues {
  const repoId =
    template.repoId !== undefined && repoIds.includes(template.repoId) ? template.repoId : null
  return {
    title: template.title,
    description: template.description,
    repoId,
    priority: template.priority ?? 0
  }
}
