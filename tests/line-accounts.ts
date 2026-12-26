// What may be missing after a merge, checked from the texts alone. It shares
// no code with merge.ts, so one mistake can't hide in both.
export interface MergedTexts { base?: string, cloud: string, local: string, result: string, extra?: string }
// A Windows line break is one break. The text may end in the first half of one.
const lines = (text: string) => text.split('\n').map(line => line.replace(/\r$/, '')).filter(line => line.trim())
const count = (list: readonly string[], line: string) => list.filter(other => other === line).length
const words = (line: string) => line.split(/\s+/).filter(Boolean)
function holds(line: string, inside: string) {
  const left = words(inside)
  return words(line).every(word => { const at = left.indexOf(word); if (at < 0) return false; left.splice(0, at + 1); return true })
}
/** The lines that are missing without a reason. */
export function unaccounted({base, cloud, local, result, extra}: MergedTexts) {
  const before = lines(base ?? ''), after = [...lines(result), ...lines(extra ?? '')], missing: string[] = []
  for (const [side, other] of [[lines(cloud), lines(local)], [lines(local), lines(cloud)]] as const) for (const line of new Set(side)) {
    let short = count(side, line) - count(after, line)
    if (short <= 0) continue
    // The other side took it out. Where a line stood twice, that can be another
    // one than here, and what both still have must stay.
    if (base !== undefined && (after.includes(line) || !other.includes(line))) short -= Math.max(0, count(before, line) - count(other, line))
    if (short <= 0) continue
    if (after.some(now => now !== line && !side.includes(now) && holds(line, now))) continue
    const old = before.find(old => line.startsWith(old) && !other.includes(old)), tail = old === undefined ? '' : line.slice(old.length)
    if (tail.trim() && other.some(now => !before.includes(now) && after.includes(now + tail))) continue
    missing.push(line)
  }
  return missing
}
