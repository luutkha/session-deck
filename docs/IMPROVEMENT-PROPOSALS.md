# Improvement proposals (codebase analysis, 2026-12-20)

Analysis only — nothing here is implemented. Measured against the tree at commit 86158a5 (D149).

## Baseline measured

| Metric | Value |
|---|---|
| TS/TSX files | 1,109 (182,107 lines) |
| Test files / lines | 446 / 77,131 (42% of the tree) |
| e2e suites / script lines | 105 / 22,647 |
| IPC handlers / shared API methods / Jarvis tools | 139 / 164 / 120 |
| Unit suite | 7,234 passed, 1 failed (37.4 s) |
| Build | renderer 1,930 KB + pdf 463 KB + css 123 KB; main 1,505 KB |
| Type escape hatches | 9 `any`, 0 `@ts-ignore`, 0 `@ts-expect-error` |
| `npm audit` | 33 vulnerabilities (5 critical, 15 high, 13 moderate) |

## What is already strong — do not regress

- Type safety: strict TS with `noUnusedLocals` / `noImplicitReturns`, near-zero escape hatches.
- XSS: both HTML sinks sanitized (`MarkdownView.tsx` and `fileViewLogic.ts` use DOMPurify), CSP set, contextIsolation true, nodeIntegration false, will-navigate guard, openExternal http(s)-only.
- Data safety: every Office file write is temp-file + rename, unreadable files copied to .broken-<time>.json (a real data-loss bug was fixed this way — see LESSONS).
- Test depth: 7,235 unit tests plus 105 e2e suites against the built app.
- Knowledge base: D01–D149 + W01–W13, per-feature matrices, a genuinely valuable LESSONS.md.
- Conventional commits, 213 commits in two months, docs shipped in the same commit as the code.

The problems below are about **enforcement and scale**, not about care.

---

## P0 — Security and supply chain

### 1. `npm audit`: 33 vulnerabilities, 5 critical

Direct dependencies that are hit:

| Package | Installed | Severity | Fix |
|---|---|---|---|
| dompurify | 3.4.17 | high | auto (3.4.19+) — **do this first** |
| pdfjs-dist | 5.7.284 | high | 6.5.438 |
| electron | 34.5.8 | high | 45.8.2 (large jump — plan it) |
| electron-builder | 25.1.8 | high | 26.18.0 |
| @electron/rebuild | 3.x | high | 4.2.1 |
| vite | 6.4.4 | critical | auto (6.4.6+) |
| vitest | 3.2.7 | critical | 5.1.2 (major) |

Transitive criticals: cross-spawn, tar (both via electron-builder/rebuild), tinypool (via vitest).

Why this ranks first: **DOMPurify is the markdown sanitizer** — a bypass there is a live XSS in the preview pane, and it is a one-line upgrade. **pdfjs-dist renders untrusted PDFs** and has a history of viewer-side code execution. **Electron 34 is many majors behind** and no longer receives Chromium security patches; the app renders untrusted markdown/HTML and opens remote content, so an outdated Chromium matters more here than in a typical desktop app.

Order of work: dompurify + vite + @electron/rebuild (minutes) → pdfjs-dist (check the e2e-fileview-bigpdf suite) → electron-builder → Electron 45 as its own migration branch, not a casual bump.

### 2. `allowScripts` in package.json is not an npm field
npm ignores it (pnpm uses `onlyBuiltDependencies`, Bun uses `trustedDependencies`). The postinstall that patches node-pty and runs electron-builder install-app-deps may therefore be skipped on a clean install by a different package manager. Use the standard field or pin the package manager in the README.

### 3. `release-alt/` (864.6 MB) is untracked but not ignored
`release/` is in .gitignore; `release-alt/` is not, and git reports it as untracked. One careless `git add -A` commits 864 MB. Add it to .gitignore (or delete it — HANDOFF says nothing still needs it).

---

## P1 — Automated quality gates (biggest systemic gap)

### 4. There is no lint, no formatter, no CI
No ESLint, no Prettier, no .editorconfig, no .github/. `npm run build` = typecheck + bundle only.

This matters more than usual here because this project has **the strictest written conventions of any codebase in this review** (IMPLEMENTATION.md: files < ~400 lines, a header comment naming the decision, reuse shared/guards.ts, never skip a failing test). Every one of those rules is enforced by a human or agent *remembering* it, and the drift is measurable:

- **392 of ~660** non-test files over 40 lines have no (Dnn) header comment.
- **22** non-test files exceed the 400-line rule — up to officeWiring.ts at **5,833 lines** (14.6x the rule).
- shared/guards.ts exists and there are currently **0** local copies of isRecord/errorMessage — good, but nothing prevents the next one.

Proposal:
- ESLint flat config + typescript-eslint (type-aware) with max-lines (warn at 500, ignore-list the known god files so it ratchets down), no-restricted-syntax banning local isRecord/errorMessage definitions, and a small repo script asserting the (Dnn) header on changed files.
- Prettier for formatting (the tree is already consistently formatted — make it mechanical).
- `npm run lint`, wired into `npm run build`.
- GitHub Actions: typecheck → lint → vitest → optional build + a *fast* e2e tier.

This is the highest-leverage single change: it converts the entire written standard into an executable one.

### 5. No coverage measurement
`@vitest/coverage-v8` is not installed; coverage/ is gitignored but nothing generates it. 182k lines of source with no way to see what is untested. Add coverage-v8, publish a text summary, and ratchet the threshold from its current value upward (never down). Prioritise the main-process IPC layer and the Office wiring.

---

## P2 — God files

### 6. `officeWiring.ts` is 5,833 lines
34 IPC handlers, 133 catch blocks, 181 closures, 7 exports. The irony is in the repo: `officeWiringLogic.ts`'s own header says it was extracted *"so that file stays small"*.

The file already carries clean internal seams:

    // ---- D120: per-task activity log ----
    // ---- repos ----
    // ---- D102: per-developer settings ----
    // ---- D105: saved task templates ----
    // ---- snapshots and change pushes ----
    // ---- tasks, questions, sessions ----

Split on those seams into main/office/wiring/{repos,developers,templates,snapshots,tasks,questions,activity}.ts sharing one OfficeWiringDeps object, and split officeWiring.test.ts (5,849 lines) alongside so tests track the modules. Mechanical, low-risk, high payoff.

Other files over the 400-line rule:

| File | Lines |
|---|---|
| main/office/officeTools.ts | 2,483 |
| main/jarvis/jarvisTools.ts | 1,355 |
| renderer/office/officeEditorLogic.ts | 1,249 |
| main/office/officeTasksRules.ts | 1,236 |
| main/app/sessionController.ts | 1,220 |
| renderer/office/officeLogic.ts | 1,184 |
| shared/types.ts | 1,070 |
| main/index.ts | 1,069 (42 wiring calls) |
| main/office/officeWiringLogic.ts | 927 |
| main/jarvis/appTools.ts | 751 |

### 7. `src/renderer/office/` is 12,505 lines in 36 files, all in the first bundle
`src/renderer/code/` is 5,885. Neither is needed at first paint — see #12.

---

## P3 — The IPC contract

### 8. 164 methods in one flat file, 657 lines of hand-written preload
`shared/ipc.ts` is 36 KB with all 164 Api members in one undivided block (no domain grouping). `src/preload/index.ts` is 657 lines of boilerplate written by hand. A feature therefore touches types.ts, ipc.ts, preload/index.ts, ipcHandlers.ts and ipcValidation.ts by hand — and **nothing checks that the preload surface still matches the channel map**. A renamed channel becomes undefined-is-not-a-function in the renderer at runtime, in production, with no compile error.

Proposal, in order of risk:
1. **Add a contract test** (cheapest, biggest win): assert a 1:1 match between IPC.* channels, the Api interface, the preload implementation, and the ipcMain.handle registrations. Catches drift with zero codegen risk.
2. Split shared/ipc.ts into shared/ipc/{sessions,code,office,jarvis,usage,notes,settings}.ts with a barrel that preserves the exact public shape (purely additive, no contract change).
3. Later, optionally generate the preload from the channel map.

---

## P4 — Tests

### 9. One genuinely fragile test
`src/main/attention/claudeSettings.test.ts > is valid bash` fails on this PC. The guard is wrong: this PC's bash is a broken WSL stub that exits 3 and writes a relay error to **stderr** but produces **no** result.error, so the "no bash on this PC" early-return never fires.

The project's own rule (IMPLEMENTATION.md section 5.1) says a test that cannot run in the environment must context.skip(), *never an early return*. Fix the guard to detect the broken-shell case and skip properly, and run the syntax check against a known-good shell (Git Bash on Windows). This is the only failing test in 7,235 — it currently reads as a product defect rather than an environment artefact, which costs real triage time.

Suite runtime (37.4 s) is fine; no change needed.

---

## P5 — E2E orchestration

### 10. 105 suites, no aggregate runner
105 near-identical npm script entries and no runner that chains them. `npm run e2e` points at scripts/e2e.cjs, which is a single smoke suite that **rolls its own CDP client** instead of using e2e-lib.cjs (only 2 of 105 files do this — e2e-lib.cjs and e2e-resume.cjs).

There is also no tiering between fast suites and the real-Claude ones, which cost the user's plan (IMPLEMENTATION.md section 5.2 flags this).

Proposal: scripts/e2e-all.cjs with tags (fast / office / real-agent / visual), a manifest, isolated CDP ports, bounded parallelism, and a summary report; fold e2e.cjs and e2e-resume.cjs onto e2e-lib.cjs; expose npm run e2e:fast and npm run e2e:all.

### 11. 15 e2e suites are undocumented
`e2e-grid-shots` (the screenshot-regression suite), `e2e-theme`, `e2e-grid`, `e2e-preview`, `e2e-preview-history`, `e2e-tab-working`, `e2e-open-editor`, `e2e-osc-link`, `e2e-gpumode`, `e2e-hiddenpane`, `e2e-livepanes`, `e2e-opencode-go-poll`, `e2e-opencode-go-real`, `e2e-resetmodes`, `e2e-annotate` appear nowhere in FEATURES.md — against IMPLEMENTATION.md section 6, which requires every new e2e to be listed in FEATURES.md section 3.7. A manifest generated from each script's header comment would fix this permanently.

---

## P6 — Runtime

### 12. Renderer first paint parses 1,930 KB
Plus 463 KB pdf chunk and 123 KB CSS. D87 already added esbuild minification; the next lever is code-splitting. React.lazy the mode workspaces (Office / Code / Hub) so the first window parses Ops-only code, and load pdfjs-dist only when a PDF is actually opened. Target: initial renderer parse < 1 MB, measured with the **existing** scripts/bench-startup.cjs — reuse that tool as the gate rather than adding a new one.

### 13. 240 raw timers, no ownership model
setTimeout/setInterval are scattered across main and renderer with no single owner and no shutdown sweep. Every one is a potential leak and a source of the timing flakiness LESSONS.md keeps recording. Proposal: one Timers owner in main (dispose-all on shutdown) plus useInterval/useTimeout hooks in the renderer, so every timer is owned, cancellable, and testable under fake timers. Mechanical and low-risk; it removes a whole class of flake.

---

## P7 — Knowledge base hygiene

### 14. `HANDOFF.md` is 63.9 KB, not "one page"
AGENTS.md and CLAUDE.md both describe it as *"one-page current state"*. It is 177 lines of 150-decision history. `DECISIONS.md` is 151 KB / 451 lines with 89 D and 13 W entries; `FEATURES.md` is 299 KB. Proposal: keep HANDOFF.md a genuine one-pager (current state + open gaps) and move dated history to docs/HISTORY.md; leave DECISIONS.md as-is — its append-only + "superseded by Dnn" shape is the right design — but add a table of contents; split FEATURES.md per domain if loading cost becomes painful.

### 15. `AGENTS.md` and `CLAUDE.md` contradict each other
CLAUDE.md says *"AGENTS.md mirrors this read-first list; keep them in sync"*, but AGENTS.md is 11 lines and CLAUDE.md is 32 — they duplicate the same 7-item list in two places and already differ. A contradiction inside the agent entry point misleads exactly the audience it is written for. Make one the single source and the other a one-line pointer.

---

## Suggested sequence

1. **Days, low risk:** dompurify + vite + @electron/rebuild bumps; release-alt/ to .gitignore; fix the is-valid-bash skip guard.
2. **A week, high leverage:** ESLint + Prettier + npm run lint + GitHub Actions + coverage-v8 with a ratcheting threshold. This is what stops the drift, not just records it.
3. **A sprint:** split officeWiring.ts and officeWiring.test.ts on their existing section seams; split shared/ipc.ts; add the IPC/preload contract test.
4. **Then:** Electron 45 migration on its own branch; e2e-all.cjs; renderer code-splitting measured with bench-startup.cjs; the Timers owner; docs split.

Each step is independent and independently shippable; none needs a product decision.