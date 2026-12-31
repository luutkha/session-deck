// IPC contract. Renderer -> main via invoke (request/response); main -> renderer via events.
import type {
  AppSettings, ChecklistItem, JarvisConfirmRequest, JarvisUiCommand, JarvisSchedule, JarvisVoiceResult, JarvisMcpInfo, QueuedPrompt, SessionPreset, ConversationSearchResult, CreateSessionInput, Group, Id, NoteLink, RuntimeState, Session, StatusDef, StoreData, LoginItemState, OpenLinkResult, QuotaAlert, ResolvedLink, SettingsPatch, SoundEvent, UsageRefreshResult, UsageState, WorkerInfo, TimelineTurn, AwaySummary, QuotaAutopilotState, CrashReport,
  Repo, RepoBranches, CreateWorktreeInput, CreateWorktreeResult, WorktreeChanges, FileDiff, DiscardResult, DiagnosticsReport, FilePreview, FileViewResult, FileViewRangeResult, FileViewStat, OpencodeInfo, WindowState, WindowRole,
  BranchStatus, CommitInput, CommitResult, OpenInEditorResult, PushResult, PullResult, PullRequestInput, PullRequestResult, MergeResult, WorktreeRemovalInfo, WorktreeRemoveOptions, WorktreeRemoveResult,
  GpuInfo, GpuPref, CompareChoices, ConflictFile, ConflictPick, ConflictResult, WorktreePrStatus, TokenReport, MorningBrief
} from './types'
import type { StorePatch } from './storePatch'
import type { NoteLinkStatus } from './prLink'
import type {
  OfficeAdvisorRole,
  OfficeAnswerInput,
  OfficeConfigImportPreview,
  OfficeDeveloperAgent,
  OfficeDeveloperConfig,
  OfficeReleaseNotes,
  OfficeSettingsFile,
  OfficeSnapshot,
  OfficeSubmitOptions,
  OfficeTaskAction,
  OfficeTaskPriority,
  OfficeActivityEntry,
  OfficeFlowPlan,
  OfficeMetrics
} from './officeTypes'

export const IPC = {
  // store (renderer -> main, invoke)
  storeGet: 'store:get',
  sessionCreate: 'session:create',
  conversationSearch: 'conversation:search', // (query 2..200 chars) -> ConversationSearchResult: text in past Claude conversations (D52)
  sessionFork: 'session:fork', // (id) -> Session: a new Claude session on a copy of this conversation (D52)
  sessionMoveToCode: 'session:moveToCode', // (sessionId, worktreeId) -> Session: an Ops session moves into a Code worktree, restarted there with a fresh conversation (D88)
  jarvisOpen: 'jarvis:open', // () -> Session: the Jarvis session, created (and started) on first use; a closed one is reopened (D53)
  jarvisReset: 'jarvis:reset', // () -> Session: Jarvis starts over with a new conversation (D53)
  jarvisSchedulesGet: 'jarvis:schedulesGet', // () -> JarvisSchedule[] (D54)
  jarvisScheduleRemove: 'jarvis:scheduleRemove', // (id) (D54)
  jarvisScheduleSetEnabled: 'jarvis:scheduleSetEnabled', // (id, enabled boolean) (D54)
  jarvisVoice: 'jarvis:voice', // () -> JarvisVoiceResult: listen for one sentence and send it to Jarvis (D54)
  jarvisVoiceCancel: 'jarvis:voiceCancel', // () stops listening (D54)
  jarvisUndo: 'jarvis:undo', // () -> string: undoes Jarvis's last reversible action (D54)
  jarvisMcpInfo: 'jarvis:mcpInfo', // () -> JarvisMcpInfo: the always-on MCP endpoint outside agents use (D147)
  jarvisMcpApply: 'jarvis:mcpApply', // () -> JarvisMcpInfo: rebinds the MCP server to the port saved in settings (D147)
  jarvisMcpRotateToken: 'jarvis:mcpRotateToken', // () -> JarvisMcpInfo: gives outside agents a new token (D147)
  jarvisConfirmReply: 'jarvis:confirmReply', // (requestId, yes boolean): the user's answer to an evJarvisConfirm (D53)
  officeState: 'office:state', // () -> OfficeSnapshot: advisers, developers, tasks, questions, settings (D101)
  officeStartAdvisors: 'office:startAdvisors', // () -> OfficeSnapshot: makes sure each adviser role has its ONE main session (D101)
  officeCreateDeveloper: 'office:createDeveloper', // (name, worktreeId | null, repoId? | null, agent? | null; D106) -> OfficeSnapshot: a new developer session; D102: a repoId gives it its own new worktree (D101)
  officeAnswerQuestion: 'office:answerQuestion', // (questionId, answer text <= 4000) -> OfficeSnapshot: the real person answers a Question hub entry (D101)
  officeAnswerQuestions: 'office:answerQuestions', // (OfficeAnswerInput[]) -> OfficeSnapshot: structured answers; the Tech Lead hears once every question of the task is answered (D102)
  officeSubmitTask: 'office:submitTask', // (title <= 120, description <= 8000, repoId? | null, OfficeSubmitOptions?) -> OfficeSnapshot; D105: options.backlog saves it for later;: the user sends a task to the team: stored as a task and handed to the Tech Lead, who consults BA, SA and DBA (D101)
  officeSetSettings: 'office:setSettings', // (OfficeSettingsFile) -> OfficeSnapshot: hub root, question hub file, model, developer, templates, custom roles, workflow, repos (D101, D102)
  officeTaskAction: 'office:taskAction', // (taskId, OfficeTaskAction) -> OfficeSnapshot: retry the last step, nudge the owner or cancel (D102)
  officeReadReport: 'office:readReport', // (taskId) -> string: the completion report markdown; marks it read (D102)
  officeSetDeveloperConfig: 'office:setDeveloperConfig', // (sessionId, OfficeDeveloperConfig | null) -> OfficeSnapshot: per-developer override, restarts the session (D102)
  officeAddRepo: 'office:addRepo', // (folder) -> OfficeSnapshot: adds the git repo (Code mode list too) to the office repos (D102)
  officeRemoveRepo: 'office:removeRepo', // (repoId) -> OfficeSnapshot: removes it from the office repos only (D102)
  officeBuildKnowledge: 'office:buildKnowledge', // (folder) -> OfficeSnapshot: marks it building and asks Jarvis to scan it into every adviser's knowledge hub (D103)
  officePlanFeedback: 'office:planFeedback', // (taskId, text <= 4000) -> OfficeSnapshot: the person asks the Tech Lead to change the waiting plan (D104)
  officeDismissErrors: 'office:dismissErrors', // () -> OfficeSnapshot: clears the Office error banner (D104)
  officeSaveTemplate: 'office:saveTemplate', // (taskId) -> OfficeSnapshot: saves the task as a template (D105)
  officeDeleteTemplate: 'office:deleteTemplate', // (templateId) -> OfficeSnapshot (D105)
  officeReleaseNotes: 'office:releaseNotes', // (days 1..365) -> OfficeReleaseNotes: notes from the reports of tasks done in that range, saved under office/release-notes (D105)
  officeImportIssues: 'office:importIssues', // (repoId) -> OfficeSnapshot: open GitHub issues of the repo become backlog tasks (gh; a re-import updates, never duplicates) (D105)
  officeFreshAdvisor: 'office:freshAdvisor', // (role) -> OfficeSnapshot: the adviser starts a new conversation (its knowledge hub stays) (D105)
  officeResetAdvisors: 'office:resetAdvisors', // () -> OfficeSnapshot: destroys adviser sessions only (developers untouched)
  officeCleanupDeveloper: 'office:cleanupDeveloper', // (sessionId) -> OfficeSnapshot: closes the developer and forgets its worktree; folder and branch stay (D105)
  officeSetTaskPriority: 'office:setTaskPriority', // (taskId, 0..3) -> OfficeSnapshot (D105)
  officeExportConfig: 'office:exportConfig', // () -> string | null: asks where to save, writes OfficeConfigExport there, returns the path (null = cancelled) (D106)
  officeReadConfigFile: 'office:readConfigFile', // () -> OfficeConfigImportPreview | null: asks for a file, validates it and lists what would change; nothing changes yet (D106)
  officeTaskActivity: 'office:taskActivity', // (taskId) -> OfficeActivityEntry[]: the task's activity log (tool calls, prompts, answers, the app's moves, turns with cost), oldest first (D120)
  officeContinueAll: 'office:continueAll', // () -> OfficeSnapshot: Continue on every task paused by an app restart (D120)
  officeLandAll: 'office:landAll', // (repoId) -> OfficeSnapshot: lands every done task of that repo that still needs a merge, one at a time, by workflow.landMode (D120)
  officeOpenPr: 'office:openPr', // (taskId) -> OfficeSnapshot: pushes the developer's branch and opens a PR (gh), whatever the land mode (D120)
  officeSummarizeFreshAdvisor: 'office:summarizeFreshAdvisor', // (role) -> OfficeSnapshot: the adviser writes a summary into its knowledge hub, then starts a fresh conversation (D120)
  officeImportJira: 'office:importJira', // (ticketIds string[] 1..50, repoId | null) -> OfficeSnapshot: backlog tasks for Jira tickets (refused while the Jira guide is empty; never duplicates) (D120)
  officeCompileFlow: 'office:compileFlow', // (prompt 1..4000) -> OfficeFlowPlan: the PM turns the person's plain-words flow into routes of steps; nothing is saved (Save goes through officeSetSettings flowPlan) (D121)
  officeMetrics: 'office:metrics', // (days 1..365) -> OfficeMetrics: first-pass rate, rework, cost, time per step over finished user tasks (D122)
  officeOpenTaskLink: 'office:openTaskLink', // (taskId, 'brief' | 'pr') -> void: opens the task's brief file or PR page (main resolves it, never a renderer path) (D120)
  jarvisUiReply: 'jarvis:uiReply', // (commandId, ok boolean, text <= 20000): the window's answer to an evJarvisUi (D55)
  sessionRename: 'session:rename',
  sessionSetStatus: 'session:setStatus',
  sessionMove: 'session:move', // to group + index
  sessionRemove: 'session:remove',
  sessionClose: 'session:close', // kill process + mark closed (moves to the Closed section)
  sessionReopen: 'session:reopen', // clear closed + start with --resume
  sessionSetMuted: 'session:setMuted', // (id, muted boolean) no desktop notice / attention sound for this session (D151 #31)
  sessionSetKeepAwake: 'session:setKeepAwake', // (id, keepAwake boolean) exempt a session from the idle sleep timer
  sessionSetKeepCache: 'session:setKeepCache', // (id, keepCache boolean) D137: warm prompt cache + never auto-sleep
  sessionSetTags: 'session:setTags', // (id, tags string[]) -> void; normalised and capped by main (D86)
  sessionSetNotes: 'session:setNotes', // (id, notes string <= 20000 chars)
  sessionSetNextStep: 'session:setNextStep', // (id, text <= 300 chars; empty clears) D148 next step of the session notes
  sessionSetNoteLinks: 'session:setNoteLinks', // (id, links <= 20; each {id, kind, label, url}) D148 notes link chips
  sessionBranch: 'session:branch', // (id) -> string | null: checked-out branch of the session folder (D148; null = not a git repo / detached)
  sessionLinkStatus: 'session:linkStatus', // (id, urls <= 20) -> NoteLinkStatus[]: live GitHub / GitLab PR status for the notes links (D149; gh / glab optional)
  sessionSetChecklist: 'session:setChecklist', // (id, items <= 100; ids unique; text 1..300)
  briefGet: 'brief:get', // ('start' | 'day') -> MorningBrief: local data only (D151 #18)
  briefSeen: 'brief:seen', // () -> void: the person saw the brief; the next start brief begins here (D151 #18)
  usageTokens: 'usage:tokens', // (days 1..30) -> TokenReport from the Claude transcripts (D151 #13)
  sessionExportConversation: 'session:exportConversation', // (id, 'markdown' | 'html') -> saved path | null (cancelled) (D151 #17)
  sessionSendPrompt: 'session:sendPrompt', // (id, text <= 4000) -> string: wakes/starts the session if needed, types it when idle, queues it behind a running turn (D151 #3)
  sessionSetQueue: 'session:setQueue', // (id, prompts <= 20; ids unique; text 1..4000) D47 prompt queue
  presetSave: 'preset:save', // (preset) D49: add or replace a saved New Session form (max 30)
  presetRemove: 'preset:remove', // (id) D49
  sessionSendQueuedNow: 'session:sendQueuedNow', // (id, promptId) type that queued prompt now and drop it from the queue (D47)
  sessionSetActive: 'session:setActive', // renderer tells main which session is on screen (attention is suppressed for it)
  groupCreate: 'group:create',
  groupRename: 'group:rename',
  groupRemove: 'group:remove', // sessions become ungrouped
  groupSetCollapsed: 'group:setCollapsed',
  groupReorder: 'group:reorder',
  statusUpsert: 'status:upsert',
  statusRemove: 'status:remove',
  statusReorder: 'status:reorder', // order = exact permutation of all status ids; the array order is the Hub column order
  // pty (renderer -> main)
  ptyWrite: 'pty:write',
  ptyResize: 'pty:resize',
  ptyRestart: 'pty:restart',
  ptyReplay: 'pty:replay', // invoke -> PtyReplay (buffered output for reattach)
  clipboardHasImage: 'clipboard:hasImage', // () -> boolean: OS clipboard has image pixels and no plain text (D126)
  clipboardPrepareImage: 'clipboard:prepareImage', // () -> boolean: rewrite clipboard image as PNG (D128; Mac TIFF)
  clipboardImageTempPath: 'clipboard:imageTempPath', // () -> string | null: write clipboard image to a temp PNG (D128; Cursor)
  // attention
  attentionClear: 'attention:clear',
  attentionMarkUnread: 'attention:markUnread', // the user flags a session (silent bell)
  appUserActivity: 'app:userActivity', // fire-and-forget, no args: the user pressed a key / clicked / scrolled in the window (throttled by the renderer)
  settingsSetSound: 'settings:setSound',
  // dialogs
  pickFolder: 'dialog:pickFolder',
  pickAttachFiles: 'dialog:pickAttachFiles', // (defaultPath?) -> absolute paths[] | null; terminal "Import File…" (D130)
  settingsUpdate: 'settings:update', // SettingsPatch -> the full resolved AppSettings (also persisted in StoreData.settings)
  loginItemGet: 'app:loginItemGet',
  loginItemSet: 'app:loginItemSet', // start SessionDeck when the user signs in to Windows (packaged app only)
  gpuInfo: 'gpu:info', // () -> GpuInfo & { pref }: how this run renders + the saved acceleration preference (no-GPU support)
  gpuSetPref: 'gpu:setPref', // (pref 'auto'|'on'|'off') -> void: saved now, applied at the next start
  gpuReportProbe: 'gpu:reportProbe', // (softwareSeen: boolean) -> void: the window's own WebGL probe found a software renderer (or not)
  linkResolve: 'link:resolve', // (sessionId, candidates[]) -> (ResolvedLink | null)[]; main checks the file system
  fileViewRange: 'file:viewRange', // (sessionId, text, start, end) -> FileViewRangeResult; a byte range of a big PDF (D75)
  fileViewStat: 'file:viewStat', // (sessionId, text) -> FileViewStat; mtime + size of the viewed file, for live reload (D74)
  pickViewFile: 'dialog:pickViewFile', // open-file dialog for the palette's "Preview file..." -> absolute path | null (D74)
  opencodeInfoGet: 'opencode:infoGet', // () -> OpencodeInfo (D74)
  opencodeRecheck: 'opencode:recheck', // () -> OpencodeInfo; clears the cached probe and probes again (D74)
  fileViewDetach: 'file:viewDetach', // (sessionId, text) -> void; opens the file viewer in its own small window (D73)
  changesDetach: 'changes:detach', // (worktreeId) -> void; opens the Changes panel of that worktree in its own window, or focuses the one already open (D83)
  changesAttach: 'changes:attach', // (worktreeId) -> void; shows that worktree's Changes tab in the app window and closes the detached window (D84)
  fileViewRead: 'file:viewRead', // (sessionId, text) -> FileViewResult; main re-resolves the link text, reads capped, converts docx/xlsx/csv (D73)
  linkOpen: 'link:open', // (sessionId, text, reveal) -> OpenLinkResult; main re-resolves, never trusts the renderer
  sessionSleep: 'session:sleep', // stop the Claude process of a session (card and conversation stay); activating it later resumes it
  appQuit: 'app:quit', // really quit (the window close button may only hide to the tray)
  usageGet: 'usage:get',
  usageRefresh: 'usage:refresh', // manual: ask Anthropic's usage endpoint with the local Claude login token (main process only)
  pickSoundFile: 'dialog:pickSoundFile', // audio file picker for custom notification sounds -> absolute path | null
  workersGet: 'workers:get', // -> WorkerInfo[] (OpenCode workers started from inside open Claude sessions)
  timelineGet: 'timeline:get', // (sessionId) -> TimelineTurn[] newest first (D29)
  awayGetLast: 'away:getLast', // -> AwaySummary | null: the last non-empty summary of this app run
  quotaAutopilotGet: 'quota:autopilotGet', // -> QuotaAutopilotState (D30)
  crashReportGet: 'crash:reportGet', // -> CrashReport | null: the last run did not quit cleanly (D151 #22)
  crashReportDismiss: 'crash:reportDismiss', // () -> void: hide the crash notice
  uiThemeReport: 'ui:themeReport', // renderer -> main (send): 'dark' | 'light', for the native window background (D151)
  crashRestore: 'crash:restore', // () -> number: start the sessions of the crash report in the background
  quotaSleepIdle: 'quota:sleepIdle', // -> Id[] slept: open, running, not-working sessions except Keep awake / Remote Control
  quotaWake: 'quota:wake', // ({ sendContinue: boolean }) -> Id[] woken: the sessions held by the autopilot, in the background
  // Code mode (D31)
  repoAdd: 'repo:add', // (folder path) -> Repo; the git top-level of that folder; an already added repo is returned as is
  repoRemove: 'repo:remove', // (repoId) removes the repo, its worktrees and their sessions from SessionDeck; files and branches stay on disk
  repoSetCollapsed: 'repo:setCollapsed', // (repoId, collapsed)
  repoBranches: 'repo:branches', // (repoId) -> RepoBranches
  worktreeCreate: 'worktree:create', // (CreateWorktreeInput) -> CreateWorktreeResult: git worktree add -b, then the first session starts in it
  worktreeRemove: 'worktree:remove', // (worktreeId, WorktreeRemoveOptions?) -> WorktreeRemoveResult: stops and removes its sessions and forgets it; the folder and branch stay on disk unless deleteFromDisk (D60)
  worktreeRemovalInfo: 'worktree:removalInfo', // (worktreeId) -> WorktreeRemovalInfo: what deleting it from disk would lose (D60)
  worktreeBranchStatus: 'worktree:branchStatus', // (worktreeId) -> BranchStatus: remote, upstream, ahead/behind, uncommitted, PR page (D60)
  worktreeCommit: 'worktree:commit', // (CommitInput) -> CommitResult: commits exactly the given uncommitted files (D60)
  worktreePush: 'worktree:push', // (worktreeId) -> PushResult: git push -u <remote> <branch>, never forced (D60)
  worktreePull: 'worktree:pull', // (worktreeId) -> PullResult: git fetch, then merge --ff-only (never a merge commit, rebase or stash)
  worktreeOpenInEditor: 'worktree:openInEditor', // (worktreeId, relPath, line) -> OpenInEditorResult: VS Code at the line, else the OS default app (D89)
  worktreeCreatePr: 'worktree:createPr', // (worktreeId, PullRequestInput) -> PullRequestResult: pushes if needed, then gh pr create or opens the host's PR page (D60)
  worktreeMerge: 'worktree:merge', // (worktreeId) -> MergeResult: merges the branch into its base in the repository folder (D60)
  worktreeSetCollapsed: 'worktree:setCollapsed', // (worktreeId, collapsed)
  worktreeChanges: 'worktree:changes', // (worktreeId, { allowCached? }) -> WorktreeChanges (recomputed now; pollers may take a result up to 4 s old)
  worktreeSetCompareRef: 'worktree:setCompareRef', // (worktreeId, ref | null) -> WorktreeChanges: compare with a branch/tag/commit, null = the base (D151 #8)
  worktreeCompareChoices: 'worktree:compareChoices', // (worktreeId) -> CompareChoices: branches, tags, recent commits for the Compare picker (D151 #8)
  worktreeConflictRead: 'worktree:conflictRead', // (worktreeId, path) -> ConflictFile: text of a conflicted file (D151 #9)
  worktreeConflictPick: 'worktree:conflictPick', // (worktreeId, path, picks) -> ConflictResult: writes each block's chosen side (D151 #9)
  worktreeConflictMark: 'worktree:conflictMark', // (worktreeId, path, 'keep' | 'delete') -> ConflictResult: git add / git rm (D151 #9)
  worktreeOperationContinue: 'worktree:operationContinue', // (worktreeId) -> ConflictResult: finishes the stopped merge/rebase/cherry-pick/revert (D151 #9)
  worktreeOperationAbort: 'worktree:operationAbort', // (worktreeId) -> ConflictResult: abandons it (D151 #9)
  worktreeWatchCount: 'worktree:watchCount', // () -> number of worktrees whose files are watched now (diagnostics, tests) (D151 #28)
  worktreeWatch: 'worktree:watch', // (worktreeId, on) -> boolean: watch its files while a Changes view is open (false = cannot, keep polling) (D151 #28)
  worktreePrStatus: 'worktree:prStatus', // (worktreeId, { allowCached? }) -> WorktreePrStatus: the branch's GitHub PR and CI checks via gh (D151)
  worktreeOpenPr: 'worktree:openPr', // (worktreeId) -> void: opens the branch's PR page in the browser (D151)
  worktreeFileDiff: 'worktree:fileDiff', // (worktreeId, path) -> FileDiff; path must be one of the current changed files
  worktreeDiscardFile: 'worktree:discardFile', // (worktreeId, path) -> DiscardResult: reverts the uncommitted changes of one listed file (untracked file = deleted) (D86)
  worktreeDiscardHunk: 'worktree:discardHunk', // (worktreeId, path, hunkIndex, hunkHeader) -> DiscardResult: reverse-applies one hunk of the listed file's diff (D86)
  appDiagnostics: 'app:diagnostics', // () -> DiagnosticsReport (D86)
  filePreviewRead: 'file:previewRead', // (worktreeId, path) -> FilePreview; renderable files of the worktree (Code mode)
  windowGetState: 'window:getState', // -> WindowState
  windowPopOutCode: 'window:popOutCode', // opens (or focuses) the separate Code window
  windowDockCode: 'window:dockCode', // closes the Code window; Code mode returns to the main window's switch
  // events main -> renderer
  evStorePatch: 'ev:storePatch', // main -> renderer: StorePatch (changed sessions + top-level parts) on a revision (D151 Wave 5)
  evStoreChanged: 'ev:store',
  evRuntime: 'ev:runtime',
  ptySubscribe: 'pty:subscribe', // send (sessionIds): the sessions this window's terminal panes show; output then only goes to them (D151 Wave 5)
  evPtyData: 'ev:ptyData',
  evUsage: 'ev:usage', // main -> renderer: UsageState changed
  evSound: 'ev:sound', // main -> renderer: play the user's sound for (sessionId, event); sessionId is '' for 'quota'
  evFocusSession: 'ev:focusSession', // main -> renderer: select/open this session (tray menu, notification click)
  evQuota: 'ev:quota', // main -> renderer: QuotaAlert for an in-app toast
  evWorkers: 'ev:workers', // main -> renderer: the full WorkerInfo[] changed
  evTimeline: 'ev:timeline', // main -> renderer: (sessionId) that session's timeline changed; refetch with timelineGet
  evAwaySummary: 'ev:awaySummary', // main -> renderer: AwaySummary (non-empty) when the user comes back
  evQuotaAutopilot: 'ev:quotaAutopilot', // main -> renderer: QuotaAutopilotState changed
  evWorktreePr: 'ev:worktreePr', // main -> renderer: WorktreePrStatus that differs from the last one (D151)
  evWorktreeChanges: 'ev:worktreeChanges', // main -> renderer: WorktreeChanges recomputed (after a turn ended in that worktree)
  evWindowState: 'ev:windowState', // main -> renderer: WindowState changed
  evJarvisReply: 'ev:jarvisReply', // main -> renderer: Jarvis's reply text after a turn (Claude engine), for reading aloud (D54)
  evJarvisSchedules: 'ev:jarvisSchedules', // main -> renderer: JarvisSchedule[] changed (D54)
  evJarvisConfirm: 'ev:jarvisConfirm', // main -> renderer (main window): JarvisConfirmRequest, ask the user Yes/No (D53)
  evJarvisUi: 'ev:jarvisUi', // main -> renderer (one window): JarvisUiCommand, change what is on screen (D55)
  evOfficeChanged: 'ev:officeChanged', // main -> renderer: OfficeSnapshot changed (D101)
  evNotice: 'ev:notice' // main -> renderer: (message string) one-line advisory notice in the store banner (D79)
} as const

/** Buffered output for reattach. `seq` = sequence number of the last chunk included (0 if none).
 *  Live chunks carry increasing `seq` per session; the renderer drops live chunks with seq <= replay.seq. */
export interface PtyReplay {
  readonly data: string
  readonly seq: number
}

export interface Api {
  /** Which window this renderer runs in (fixed for its lifetime). */
  readonly windowRole: WindowRole
  /** D73: set only in a detached file-viewer window: the file it shows (link text + the session it belongs to). */
  readonly viewerRequest: { readonly sessionId: Id; readonly text: string } | null
  /** D83: set only in a detached Changes window: the worktree it shows and the title main gave the window. */
  readonly changesWindowRequest: { readonly worktreeId: Id; readonly title: string } | null
  /** D151 Wave 5: `rev` = the store revision the next `onStorePatch` builds on. */
  getStore(): Promise<{ data: StoreData; runtime: readonly RuntimeState[]; rev?: number }>
  createSession(input: CreateSessionInput): Promise<Session>
  renameSession(id: Id, name: string): Promise<void>
  setSessionStatus(id: Id, statusId: Id | null): Promise<void>
  moveSession(id: Id, groupId: Id | null, index: number): Promise<void>
  removeSession(id: Id): Promise<void>
  closeSession(id: Id): Promise<void>
  reopenSession(id: Id): Promise<void>
  createGroup(name: string): Promise<Group>
  renameGroup(id: Id, name: string): Promise<void>
  removeGroup(id: Id): Promise<void>
  setGroupCollapsed(id: Id, collapsed: boolean): Promise<void>
  reorderGroups(order: readonly Id[]): Promise<void>
  upsertStatus(status: StatusDef): Promise<void>
  removeStatus(id: Id): Promise<void>
  reorderStatuses(order: readonly Id[]): Promise<void>
  setSessionNotes(id: Id, notes: string): Promise<void>
  /** D148: replaces the session's Next step line (one line, max 300 chars; empty clears it). */
  setSessionNextStep(id: Id, text: string): Promise<void>
  /** D148: replaces the session's notes link chips (max 20; http(s) URLs, or a path for kind 'file'). */
  setSessionNoteLinks(id: Id, links: readonly NoteLink[]): Promise<void>
  /** D148: the checked-out branch of the session's folder; null when it is not a git repo or is detached. */
  sessionBranch(id: Id): Promise<string | null>
  /** D149: live GitHub PR / GitLab MR status for the notes link URLs (other URLs are skipped); gh / glab are optional. */
  sessionLinkStatus(id: Id, urls: readonly string[]): Promise<NoteLinkStatus[]>
  /** D86: replaces the session's tags (trimmed, deduped case-insensitively, capped; an empty list clears them). */
  setSessionTags(id: Id, tags: readonly string[]): Promise<void>
  setKeepAwake(id: Id, keepAwake: boolean): Promise<void>
  /** D151 (#31): mutes a session's desktop notices and attention sounds. */
  setSessionMuted(id: Id, muted: boolean): Promise<void>
  /** D137: keep prompt cache warm (and never auto-sleep). */
  setKeepCache(id: Id, keepCache: boolean): Promise<void>
  setSessionChecklist(id: Id, items: readonly ChecklistItem[]): Promise<void>
  /** D151 (#18): the morning brief; 'start' = since the last one seen (max 24 h), 'day' = the last 24 hours. */
  getMorningBrief(mode: 'start' | 'day'): Promise<MorningBrief>
  markMorningBriefSeen(): Promise<void>
  /** D151 (#13): tokens per day, session and model over the last `days` days (Claude sessions only). */
  getTokenReport(days: number): Promise<TokenReport>
  /** D151 (#17): saves the session's conversation as Markdown or HTML (a save dialog); null = cancelled. */
  exportConversation(id: Id, format: 'markdown' | 'html'): Promise<string | null>
  /** D151: the GitHub PR of the worktree's branch and its CI checks (allowCached: a result up to 90 s old). */
  worktreePrStatus(worktreeId: Id, options?: { readonly allowCached?: boolean }): Promise<WorktreePrStatus>
  openWorktreePr(worktreeId: Id): Promise<void>
  /** D151 Wave 5 (M6): the sessions this window shows in terminal panes (the full list; output goes only to those). */
  subscribePty(sessionIds: readonly Id[]): void
  /** D151 (#28): watch (true) or stop watching (false) a worktree's files for this window; resolves false when it cannot. */
  watchWorktree(worktreeId: Id, on: boolean): Promise<boolean>
  watchedWorktreeCount(): Promise<number>
  /** D151 (#3): sends a prompt the way Jarvis's send_prompt does (wake, type when idle, else queue); resolves to what happened. */
  sendPromptToSession(id: Id, text: string): Promise<string>
  /** D47: replaces the session's prompt queue (the first item is typed in when the current turn finishes). */
  setSessionQueue(id: Id, items: readonly QueuedPrompt[]): Promise<void>
  /** D52: a new Claude session that continues a copy of this session's conversation. */
  forkSession(id: Id): Promise<Session>
  /** D88: moves an Ops session into a Code-mode worktree (same card, new folder, fresh conversation). */
  moveSessionToCode(id: Id, worktreeId: Id): Promise<Session>
  /** D53: the Jarvis session (created and started on first use). */
  openJarvis(): Promise<Session>
  /** D53: removes the Jarvis session and starts a fresh one (new conversation). */
  resetJarvis(): Promise<Session>
  jarvisConfirmReply(requestId: string, yes: boolean): Promise<void>
  /** D54: voice: listen for one sentence and send it to Jarvis; stop listening; Jarvis's replies for reading aloud. */
  jarvisVoice(): Promise<JarvisVoiceResult>
  cancelJarvisVoice(): Promise<void>
  onJarvisReply(cb: (text: string) => void): () => void
  /** D54: undoes Jarvis's last reversible action; returns what happened. */
  undoJarvis(): Promise<string>
  /** D54: Jarvis's scheduled instructions. */
  getJarvisSchedules(): Promise<readonly JarvisSchedule[]>
  removeJarvisSchedule(id: string): Promise<void>
  setJarvisScheduleEnabled(id: string, enabled: boolean): Promise<void>
  onJarvisSchedules(cb: (schedules: readonly JarvisSchedule[]) => void): () => void
  onJarvisConfirm(cb: (request: JarvisConfirmRequest) => void): () => void
  /** D55: Jarvis changes what is on screen; the window answers with jarvisUiReply. */
  onJarvisUi(cb: (command: JarvisUiCommand) => void): () => void
  jarvisUiReply(commandId: string, ok: boolean, text: string): Promise<void>
  /** D147: the always-on MCP endpoint outside agents use (Settings > MCP). */
  jarvisMcpInfo(): Promise<JarvisMcpInfo>
  /** D147: rebinds the MCP server to the port saved in settings; returns the live state. */
  jarvisMcpApply(): Promise<JarvisMcpInfo>
  /** D147: rotates the outside agents' token (Jarvis's own token is unchanged). */
  jarvisMcpRotateToken(): Promise<JarvisMcpInfo>
  /** D101: Office mode. */
  officeState(): Promise<OfficeSnapshot>
  officeStartAdvisors(): Promise<OfficeSnapshot>
  officeCreateDeveloper(
    name: string,
    worktreeId: string | null,
    repoId?: string | null,
    agent?: OfficeDeveloperAgent | null
  ): Promise<OfficeSnapshot>
  officeAnswerQuestion(questionId: string, answer: string): Promise<OfficeSnapshot>
  /** D102 */
  officeAnswerQuestions(answers: readonly OfficeAnswerInput[]): Promise<OfficeSnapshot>
  officeSetSettings(settings: OfficeSettingsFile): Promise<OfficeSnapshot>
  officeSubmitTask(title: string, description: string, repoId?: string | null, options?: OfficeSubmitOptions): Promise<OfficeSnapshot>
  officeTaskAction(taskId: string, action: OfficeTaskAction): Promise<OfficeSnapshot>
  officeReadReport(taskId: string): Promise<string>
  officeSetDeveloperConfig(sessionId: string, config: OfficeDeveloperConfig | null): Promise<OfficeSnapshot>
  officeAddRepo(folder: string): Promise<OfficeSnapshot>
  officeRemoveRepo(repoId: string): Promise<OfficeSnapshot>
  /** D103 */
  officeBuildKnowledge(folder: string): Promise<OfficeSnapshot>
  /** D104 */
  officePlanFeedback(taskId: string, text: string): Promise<OfficeSnapshot>
  /** D104 */
  officeDismissErrors(): Promise<OfficeSnapshot>
  /** D105 */
  officeSaveTemplate(taskId: string): Promise<OfficeSnapshot>
  officeDeleteTemplate(templateId: string): Promise<OfficeSnapshot>
  officeReleaseNotes(days: number): Promise<OfficeReleaseNotes>
  officeImportIssues(repoId: string): Promise<OfficeSnapshot>
  officeFreshAdvisor(role: OfficeAdvisorRole): Promise<OfficeSnapshot>
  officeResetAdvisors(): Promise<OfficeSnapshot>
  officeCleanupDeveloper(sessionId: string): Promise<OfficeSnapshot>
  officeSetTaskPriority(taskId: string, priority: OfficeTaskPriority): Promise<OfficeSnapshot>
  /** D106 */
  officeExportConfig(): Promise<string | null>
  officeReadConfigFile(): Promise<OfficeConfigImportPreview | null>
  /** D120 */
  officeTaskActivity(taskId: string): Promise<readonly OfficeActivityEntry[]>
  officeContinueAll(): Promise<OfficeSnapshot>
  officeLandAll(repoId: string): Promise<OfficeSnapshot>
  officeOpenPr(taskId: string): Promise<OfficeSnapshot>
  officeSummarizeFreshAdvisor(role: OfficeAdvisorRole): Promise<OfficeSnapshot>
  officeImportJira(ticketIds: readonly string[], repoId: string | null): Promise<OfficeSnapshot>
  officeOpenTaskLink(taskId: string, kind: 'brief' | 'pr'): Promise<void>
  /** D121 */
  officeCompileFlow(prompt: string): Promise<OfficeFlowPlan>
  officeMetrics(days: number): Promise<OfficeMetrics>
  onOfficeChanged(cb: (snapshot: OfficeSnapshot) => void): () => void
  /** D52: finds text in the saved Claude conversations of SessionDeck's sessions (read-only). */
  searchConversations(query: string): Promise<ConversationSearchResult>
  /** D47: types one queued prompt now (running, awake Claude/OpenCode session only) and removes it from the queue. */
  sendQueuedNow(id: Id, promptId: string): Promise<void>
  /** D49: adds a preset or replaces the one with the same id. */
  savePreset(preset: SessionPreset): Promise<void>
  removePreset(id: Id): Promise<void>
  getUsage(): Promise<UsageState>
  getWorkers(): Promise<readonly WorkerInfo[]>
  getTimeline(sessionId: Id): Promise<readonly TimelineTurn[]>
  getLastAwaySummary(): Promise<AwaySummary | null>
  getQuotaAutopilot(): Promise<QuotaAutopilotState>
  /** D151 (#22): what was running when the last run ended without a clean quit; null after a clean quit. */
  getCrashReport(): Promise<CrashReport | null>
  dismissCrashReport(): Promise<void>
  /** Starts the crash report's sessions again in the background; resolves with how many start. */
  restoreCrashedSessions(): Promise<number>
  /** Sleeps idle sessions now for the quota (critical toast button). Resolves with the ids slept. */
  quotaSleepIdle(): Promise<readonly Id[]>
  /** Wakes the sessions held by the autopilot without opening them. Resolves with the ids woken. */
  quotaWake(options: { readonly sendContinue: boolean }): Promise<readonly Id[]>
  updateSettings(patch: SettingsPatch): Promise<AppSettings>
  getLoginItem(): Promise<LoginItemState>
  setLoginItem(openAtLogin: boolean): Promise<LoginItemState>
  /** No-GPU support: how this PC renders (hardware/software) plus the saved acceleration preference. */
  getGpuInfo(): Promise<GpuInfo & { readonly pref: GpuPref }>
  /** No-GPU support: 'auto' | 'on' | 'off', saved now and applied at the next start (SESSIONDECK_GPU still wins). */
  setGpuPref(pref: GpuPref): Promise<void>
  /** The window probed its WebGL: true = it runs on the CPU (SwiftShader, llvmpipe...). Remembered so the next start can turn the GPU process off. */
  reportGpuProbe(softwareSeen: boolean): Promise<void>
  /** Classifies terminal text (URL / existing file / existing folder, relative paths resolved against the session cwd). null = not a link. */
  resolveLinks(sessionId: Id, candidates: readonly string[]): Promise<readonly (ResolvedLink | null)[]>
  /** URL -> default browser; file -> default app (reveal=true: show in Explorer); folder -> Explorer. */
  openLink(sessionId: Id, text: string, reveal: boolean): Promise<OpenLinkResult>
  /** Absolute path of a File from a drag-and-drop (Electron webUtils); empty string when the file has no path on disk. */
  pathForFile(file: File): string
  /** D151 (#33): the interface size of this window (Electron page zoom; 0.5..2, 1 = 100 %). */
  setInterfaceZoom(factor: number): void
  /** D151: tells main the theme, so windows open on its background colour (no dark flash in Light). */
  reportTheme(theme: 'dark' | 'light'): void
  /** Puts a session to sleep now (same as the idle timer would). */
  sleepSession(id: Id): Promise<void>
  quitApp(): Promise<void>
  refreshUsage(): Promise<UsageRefreshResult>
  /** process.platform from preload (darwin / win32 / linux) — for platform-specific keys (D126). */
  readonly platform: NodeJS.Platform
  /** D155: the OS version from preload (`process.getSystemVersion()`, e.g. "10.0.26100"); the terminal reads the Windows build from it. */
  readonly osVersion?: string
  /** True when the OS clipboard has image pixels and no non-empty plain text (Electron native; sees Mac TIFF). */
  clipboardHasImage(): Promise<boolean>
  /** Rewrite the clipboard image as PNG so agents that reject Mac TIFF can read it (D128). */
  clipboardPrepareImage(): Promise<boolean>
  /** Write the clipboard image to a temp PNG path for Cursor file paste (D128). */
  clipboardImageTempPath(): Promise<string | null>
  ptyWrite(id: Id, data: string): void
  ptyResize(id: Id, cols: number, rows: number): void
  ptyRestart(id: Id): Promise<void>
  ptyReplay(id: Id): Promise<PtyReplay>
  clearAttention(id: Id): void
  markUnread(id: Id): void
  /** Tells main the user is at the keyboard (key, click or wheel in the window). Feeds the "sleep all when idle" timer. */
  reportUserActivity(): void
  setActiveSession(id: Id | null): void
  setSoundEnabled(enabled: boolean): Promise<void>
  pickFolder(): Promise<string | null>
  /**
   * Open-file dialog for the terminal "Import File…" row (D130).
   * Optional defaultPath is usually the session cwd. Cancel / empty → null.
   */
  pickAttachFiles(defaultPath?: string): Promise<readonly string[] | null>
  pickSoundFile(): Promise<string | null>
  onStoreChanged(cb: (data: StoreData) => void): () => void
  /** D151 Wave 5 (M4): a store change as a patch on a revision (see shared/storePatch). */
  onStorePatch(cb: (patch: StorePatch) => void): () => void
  onRuntime(cb: (state: RuntimeState) => void): () => void
  onPtyData(cb: (id: Id, data: string, seq: number) => void): () => void
  onUsage(cb: (state: UsageState) => void): () => void
  onAttentionSound(cb: (id: Id, event: SoundEvent) => void): () => void
  onFocusSession(cb: (id: Id) => void): () => void
  onQuotaAlert(cb: (alert: QuotaAlert) => void): () => void
  onWorkers(cb: (workers: readonly WorkerInfo[]) => void): () => void
  onTimeline(cb: (sessionId: Id) => void): () => void
  onAwaySummary(cb: (summary: AwaySummary) => void): () => void
  onQuotaAutopilot(cb: (state: QuotaAutopilotState) => void): () => void
  // Code mode (D31)
  addRepo(folder: string): Promise<Repo>
  removeRepo(repoId: Id): Promise<void>
  setRepoCollapsed(repoId: Id, collapsed: boolean): Promise<void>
  getRepoBranches(repoId: Id): Promise<RepoBranches>
  createWorktree(input: CreateWorktreeInput): Promise<CreateWorktreeResult>
  /** D60: options.deleteFromDisk also removes the folder and branch (never the repository folder). */
  removeWorktree(worktreeId: Id, options?: WorktreeRemoveOptions): Promise<WorktreeRemoveResult>
  getWorktreeRemovalInfo(worktreeId: Id): Promise<WorktreeRemovalInfo>
  getWorktreeBranchStatus(worktreeId: Id): Promise<BranchStatus>
  commitWorktree(input: CommitInput): Promise<CommitResult>
  pushWorktree(worktreeId: Id): Promise<PushResult>
  pullWorktree(worktreeId: Id): Promise<PullResult>
  openInEditor(worktreeId: Id, path: string, line: number): Promise<OpenInEditorResult>
  createWorktreePr(worktreeId: Id, input: PullRequestInput): Promise<PullRequestResult>
  mergeWorktree(worktreeId: Id): Promise<MergeResult>
  setWorktreeCollapsed(worktreeId: Id, collapsed: boolean): Promise<void>
  getWorktreeChanges(worktreeId: Id, options?: { readonly allowCached?: boolean }): Promise<WorktreeChanges>
  getWorktreeFileDiff(worktreeId: Id, path: string): Promise<FileDiff>
  /** D151 (#8): compare the Changes panel with a branch, tag or commit; null = the base again. */
  setWorktreeCompareRef(worktreeId: Id, ref: string | null): Promise<WorktreeChanges>
  worktreeCompareChoices(worktreeId: Id): Promise<CompareChoices>
  /** D151 (#9): the conflict view and the stopped operation's Continue / Abort. */
  readConflictFile(worktreeId: Id, path: string): Promise<ConflictFile>
  pickConflictSides(worktreeId: Id, path: string, picks: readonly (ConflictPick | null)[]): Promise<ConflictResult>
  markConflictResolved(worktreeId: Id, path: string, how: 'keep' | 'delete'): Promise<ConflictResult>
  continueWorktreeOperation(worktreeId: Id): Promise<ConflictResult>
  abortWorktreeOperation(worktreeId: Id): Promise<ConflictResult>
  /** D86: reverts the uncommitted changes of one listed file; an untracked file is deleted. The renderer confirms first. */
  discardWorktreeFile(worktreeId: Id, path: string): Promise<DiscardResult>
  /** D86: reverts one hunk (index + its @@ header must match the current diff, else refused). */
  discardWorktreeHunk(worktreeId: Id, path: string, hunkIndex: number, hunkHeader: string): Promise<DiscardResult>
  /** D86: versions, tool paths, folders and the error-log tail for Settings > Diagnostics. */
  getDiagnostics(): Promise<DiagnosticsReport>
  /** Rendered preview of one worktree file (rich previews, Code mode): image base64 or markdown/text. */
  getWorktreeFilePreview(worktreeId: Id, path: string): Promise<FilePreview>
  /** D73: reads the file a terminal link points at for the side-panel viewer (md, image, csv, xlsx, docx, text). */
  readFileView(sessionId: Id, text: string): Promise<FileViewResult>
  /** D73: shows the same file in its own small window (the side-panel viewer's Detach button). */
  detachFileView(sessionId: Id, text: string): Promise<void>
  /** D83: shows the worktree's Changes panel in its own window (one per worktree: a second request focuses it). */
  detachChanges(worktreeId: Id): Promise<void>
  /** D84: "dock back": the app window shows the worktree's Changes tab on one of its sessions, then the detached window closes. Rejects when the worktree has no session. */
  attachChanges(worktreeId: Id): Promise<void>
  /** D74: mtime + size of the viewed file; the open preview polls it to reload when the file changes. */
  /** D75: bytes [start, end) of a big PDF (the viewer's streamed mode); main re-resolves the text and caps the range. */
  readFileViewRange(sessionId: Id, text: string, start: number, end: number): Promise<FileViewRangeResult>
  statFileView(sessionId: Id, text: string): Promise<FileViewStat>
  /** D74: open-file dialog (viewable types first) for the palette's Preview file... -> absolute path or null. */
  pickViewFile(): Promise<string | null>
  /** D74: installed OpenCode version and --standalone support (Settings > Agents). */
  getOpencodeInfo(): Promise<OpencodeInfo>
  /** D74: probe OpenCode again now (after an upgrade) and return the new answer. */
  recheckOpencode(): Promise<OpencodeInfo>
  getWindowState(): Promise<WindowState>
  popOutCode(): Promise<void>
  dockCode(): Promise<void>
  onWorktreeChanges(cb: (changes: WorktreeChanges) => void): () => void
  /** D151: a worktree's PR status changed (any window asked for it). */
  onWorktreePr(cb: (status: WorktreePrStatus) => void): () => void
  onWindowState(cb: (state: WindowState) => void): () => void
  /** D79: a one-line advisory notice from main (shown in the existing banner, never an error by itself). */
  onNotice(cb: (message: string) => void): () => void
}

/** Command-line flag main passes to the Code window (webPreferences.additionalArguments); preload reads it. */
export const CODE_WINDOW_ARG = '--sessiondeck-window=code'
/** Launch argument of a detached file-viewer window: this prefix + encodeURIComponent(JSON {sessionId, text}) (D73). */
export const VIEWER_WINDOW_ARG_PREFIX = '--sessiondeck-viewer='
/** Launch argument of a detached Changes window: this prefix + encodeURIComponent(JSON {worktreeId, title}) (D83). */
export const CHANGES_WINDOW_ARG_PREFIX = '--sessiondeck-changes='

declare global {
  interface Window { api: Api }
}
