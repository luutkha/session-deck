// SessionDeck shared contract. Do not edit from worker tasks; report mismatches instead.
// The shapes live in ./types/<domain>.ts; this file re-exports them so every caller keeps one import path.

export type { NoteAuthor, NoteLinkKind } from './noteDetails'

export type { Id, SessionRun, AgentKind, OpencodePermissions, UiMode, SessionRole, AttentionReason, SessionActivity, SoundEvent } from './types/base'

export { QUEUE_MAX_ITEMS, QUEUE_TEXT_MAX, PRESET_MAX, PRESET_NAME_MAX, DEFAULT_STATUSES, SESSION_TAGS_MAX, SESSION_TAG_MAX_LENGTH } from './types/session'
export type { StatusDef, ChecklistItem, NoteLink, QueuedPrompt, Group, Session, ConversationHit, ConversationSearchResult, SessionPreset, RuntimeState, CreateSessionInput, HookEvent } from './types/session'

export type { StoreData } from './types/store'

export { DEFAULT_APP_SETTINGS, MIN_SLEEP_MINUTES, MAX_SLEEP_MINUTES, MIN_REMINDER_MINUTES, MAX_REMINDER_MINUTES, resolveSettings } from './types/settings'
export type { AutoStatusSettings, SleepSettings, HubSettings, LaunchSettings, AgentSettings, TraySettings, QuotaSettings, QuotaCriticalAction, QuotaResetAction, AwaySettings, ReminderSettings, CodeSettings, ShellKind, AppSettings, SettingsPatch } from './types/settings'

export { MIN_WATCH_MINUTES, MAX_WATCH_MINUTES, BULK_CONFIRM_MAX, JARVIS_MODEL_RE, JARVIS_MODEL_MAX, SESSION_MODEL_RE, SESSION_MODEL_MAX } from './types/jarvis'
export type { JarvisSchedule, JarvisVoiceResult, McpToolInfo, JarvisMcpInfo, JarvisConfirmRequest, JarvisUiAction, JarvisSoundChoice, JarvisSidebarView, JarvisUiCommand, JarvisSettings } from './types/jarvis'

export type { McpSettings } from './types/mcp'

export { COMPARE_REF_MAX, isCompareRef, CONFLICT_FILE_MAX_BYTES, WORKTREE_NAME_MAX, CHANGES_MAX_FILES, DIFF_MAX_BYTES, PREVIEW_IMAGE_MAX_BYTES, PREVIEW_TEXT_MAX_BYTES } from './types/code'
export type { CompareChoices, ConflictOperation, ConflictFile, ConflictPick, ConflictResult, WorktreePr, WorktreePrStatus, Repo, Worktree, WorktreeSource, CreateWorktreeInput, CreateWorktreeResult, RepoBranches, ChangeKind, ChangedFile, BranchStatus, CommitInput, CommitResult, PushResult, OpenInEditorResult, PullResult, PullRequestInput, PullRequestResult, MergeResult, WorktreeRemovalInfo, WorktreeRemoveOptions, WorktreeRemoveResult, WorktreeChanges, FileDiff, FilePreview } from './types/code'

export { USAGE_PROVIDERS } from './types/usage'
export type { UsageWindow, UsageProvider, AccountUsage, SessionUsage, AgentUsageStatusKind, AgentUsageStatus, UsageState, UsageRefreshErrorKind, UsageRefreshError, UsageRefreshResult, QuotaAlert, QuotaAutopilotState, CrashReport } from './types/usage'

export { TIMELINE_PROMPT_MAX, TIMELINE_MAX_TURNS_PER_SESSION, TIMELINE_MAX_AGE_DAYS } from './types/timeline'
export type { TokenCounts, TokenReport, MorningBrief, TurnEnd, TimelineTurn, AwaySessionSummary, AwaySummary } from './types/timeline'

export { FILE_VIEW_IMAGE_MAX_BYTES, FILE_VIEW_TEXT_MAX_BYTES, FILE_VIEW_DOC_MAX_BYTES, FILE_VIEW_PDF_MAX_BYTES, FILE_VIEW_PDF_STREAM_MAX_BYTES, FILE_VIEW_PDF_RANGE_MAX_BYTES, FILE_VIEW_MAX_ROWS, FILE_VIEW_MAX_COLS, FILE_VIEW_MAX_SHEETS } from './types/viewer'
export type { FileViewKind, FileViewSheet, FileView, FileViewResult, FileViewStat, FileViewRangeResult, DiscardResult } from './types/viewer'

export type { WorkerStatus, WorkerLineKind, WorkerLine, WorkerInfo } from './types/workers'

export type { WindowState, WindowRole } from './types/window'

export type { LoginItemState, GpuMode, GpuInfo, GpuPref, LinkKind, ResolvedLink, OpenLinkResult, OpencodeInfo, DiagnosticTool, DiagnosticDir, DiagnosticsReport } from './types/misc'
