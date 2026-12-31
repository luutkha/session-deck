// D120: how long an ask waits for its adviser, and the setter that shortens the wait in a test. The value lives
// here so the ask tool and the test helper share one number instead of two that drift apart.

/** D120: an ask waits this long, then the asker carries on and the answer arrives in its session. */
export const ASK_WAIT_MS = 60_000
let askWaitMs = ASK_WAIT_MS
/** D120: tests shorten the wait; production keeps the 60 s contract. */
export function setAskWaitMs(ms: number = ASK_WAIT_MS): void {
  askWaitMs = ms
}

/** D120: the ask tool reads the wait through this module, so a shortened wait is the one it uses. */
export function currentAskWaitMs(): number {
  return askWaitMs
}
