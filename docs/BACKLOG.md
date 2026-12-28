# Backlog: features proposed on 2026-11-24, not built yet

The user asked ("Notes others feature to plan, to implement in feature") to keep the other ideas as plans. Numbers are the ones of the 2026-11-24 proposal. Sizes: S under an hour, M a few hours, L a night. "Needs you" = a product decision or a real account is involved; ask before building. Built ones are in FEATURES.md (D85/D86/D87).

## Review and git
| # | Idea | Size | Plan |
|---|------|------|------|
| 5 | Open in editor at the line | M, needs you | Settings: editor (VS Code `code -g file:line`, Cursor `cursor -g`, IntelliJ `idea --line N file`); auto-detect with the diagnostics probe; new IPC `file:openInEditor` (main validates the path is inside the worktree). |
| 6 | Commit message suggestion | M, needs you | Spends model quota: run a short headless agent call on `git diff --stat` + diff head; ask the user which model/agent. |
| 16 | Archive/restore closed sessions | S | The "Closed" sidebar section already exists; add search + delete-forever + restore-all. |

## Sessions
| # | Idea | Size | Plan |
|---|------|------|------|
| 10 | Search across transcripts | L | `src/main/transcripts` exists: build an incremental index (per-file mtime), IPC `transcripts:search(query)`, results list in the palette. |
| 11 | Session templates | M | Presets exist (`presets/presetLogic.ts`); extend with first prompt + worktree flag. |
| 12 | Fork a session | M | New session with the same cwd/agent and `--resume <id> --fork-session` for Claude; for others start fresh with a summary prompt. |
| 14 | Quota-aware queue | M | `main/quota` + `queue`: when a session hits its limit, hold its queue and resume at the reset time. Check what already exists first. |

## Jarvis
| # | Idea | Size | Plan |
|---|------|------|------|
| 20 | Push-to-talk | L, needs you | Web Speech or a local model: needs a decision on privacy and provider. |

## Reliability and quality
| # | Idea | Size | Plan |
|---|------|------|------|
| 22 | Crash recovery report | M | On start, if the last quit was not clean (`quitState.ts`), show what was running and offer restore (`launchResume` already knows). |
| 24 | CI for packaged build | M | GitHub workflow: `npm ci`, typechecks, `vitest run`, `electron-vite build`, `e2e:packaged` on Windows. Needs a workflow file and the user's OK to add CI. |
| 26 | Visual regression | L | `scripts/visual/*.png` exist; compare screenshots with a tolerance after each build and report diffs. |

## Workflow polish
| # | Idea | Size | Plan |
|---|------|------|------|
| 33 | Themes and font size | S | CSS variables already drive the look (DESIGN.md); expose font size and one alternate theme. |
| 34 | Drag a file onto a session | M | Drop handler on the terminal pane that types the quoted path (Claude `@path`). |

## Larger bets (all need the user)
35 Task board (cards linked to sessions/worktrees) and 37 Remote/mobile read-only status page (security design first): dropped for now (D124). 38 Plugin/extension API: not picked (D123). 36 PR + CI status shipped as COD-24.

## Performance leftovers (D87)
Shipped in D123 Wave 5: M4 store patches, M6 pty output per window, R7 lazy `marked` (DOMPurify stays: the Word preview needs it at once), #28 file watching. See FEATURES PERF-1..4.
| Idea | Size | Plan |
|------|------|------|
| Render slicing (R2) | L | D123 Wave 5 measured it first (`bench-sessions.cjs 20 12 churn agents=8 rprofile` on the dev Mac): React reconciling is about 0.5 s of 12 s (about 4% of a core); xterm drawing and GC are the rest. Not built: half of 4% does not pay for changing every store reader. Re-measure with more agents before building it. Plan: `useSessionStore` hands out one snapshot; give components per-slice subscriptions (per session runtime) so a runtime batch re-renders only the changed rows; measure with `bench-sessions.cjs ... agents=16 rprofile` (3 runs each, results are noisy). |
| Virtualize the 500-file Changes list | M | Rows are memoized now; add windowing if a profile shows the list as hot. |
| Transcript parsing in a worker thread (M7) | M | Reuse the officeRunner worker pattern; the incremental parse already removed most of the cost. |
