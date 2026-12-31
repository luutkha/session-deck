// Office Setup screen: the one default the adviser modules share (D108). It lives in its own module because both
// the agent helpers and the template override cleaner need it, and neither may depend on the other.

import type { OfficeDeveloperAgent } from '../../../shared/officeTypes'

/** D108: an adviser that names no agent runs on Claude; no model means its agent's own default. */
export const DEFAULT_ADVISOR_AGENT: OfficeDeveloperAgent = 'claude'
