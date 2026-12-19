// Jarvis tools that reach the rest of the app (D55): settings, prompt queue, checklist, groups and statuses, presets,
// bulk actions, attention, usage and the quota autopilot, the cost report, Code mode (repos, diffs, review comments),
// worker tabs and the Code window. Same rules as jarvisTools.ts: every tool calls the path the UI calls, removals ask
// the user first, reversible actions record an undo step, every action is logged. The tools live in ./appTools/; this
// file is the public surface the other Jarvis files import.
export type { JarvisAppDeps, ToolContext } from './appTools/context'
export { settingsUndoPatch, withStatusIds } from './appTools/settingsTools'
export { createAppTools } from './appTools/createAppTools'
