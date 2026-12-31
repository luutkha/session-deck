// Office mode (D101, D102, D103): the MCP tools an Office session gets, selected by the caller's role. Every role may
// ask the advisers its template allows and list the tasks (recording on the task who was consulted); a developer reports
// on its own task; only the Tech Lead creates, assigns and controls tasks, runs developers, requests a test and raises
// questions for the real person; the Tester reports its verdict. All IO comes from OfficeToolDeps, so the tools are
// tested with fakes. The builders live in ./tools; this file is the public surface the wiring imports.
export { ASK_WAIT_MS, setAskWaitMs } from './tools/askWait'
export { createOfficeTools } from './tools/createOfficeTools'
