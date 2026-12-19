// Office mode: the one-line clip of untrusted text, shared by the desktop notice and the PM round.

/** A one-line clip of untrusted text for a notice; it truncates rather than wrapping in the desktop toast. */
export function clipText(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}\u2026` : oneLine
}
