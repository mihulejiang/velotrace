const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null

/** Wrap mixed-script titles and journal text, keeping whole characters before an ellipsis. */
export function wrapText(
  text: string,
  maxWidth: number,
  maxLines: number,
  measure: (s: string) => number,
): string[] {
  const lines: string[] = []
  let rest = text
  while (rest && lines.length < maxLines) {
    if (measure(rest) <= maxWidth) {
      lines.push(rest)
      break
    }
    const chars = segmenter
      ? Array.from(segmenter.segment(rest), (part) => part.segment)
      : Array.from(rest)
    const suffix = lines.length + 1 === maxLines ? '…' : ''
    let lo = 0
    let hi = chars.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (measure(chars.slice(0, mid).join('') + suffix) <= maxWidth) lo = mid
      else hi = mid - 1
    }
    lines.push(chars.slice(0, lo).join('') + suffix)
    if (!lo || suffix) break
    rest = chars.slice(lo).join('').trimStart()
  }
  return lines
}

/** Fit one line within the current canvas font. */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  return wrapText(text, maxWidth, 1, (str) => ctx.measureText(str).width)[0] ?? ''
}
