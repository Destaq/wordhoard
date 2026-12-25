// How much two versions of a text share at each end. Slices compare much
// faster than the characters of a long chapter one by one.
const slice = 4096
export function sameEnds(old: string, text: string) {
  const limit = Math.min(old.length, text.length)
  let head = 0, tail = 0
  while (head + slice <= limit && old.startsWith(text.slice(head, head + slice), head)) head += slice
  while (head < limit && old.charCodeAt(head) === text.charCodeAt(head)) head++
  const rest = limit - head
  while (tail + slice <= rest && old.endsWith(text.slice(text.length - tail - slice, text.length - tail), old.length - tail)) tail += slice
  while (tail < rest && old.charCodeAt(old.length - 1 - tail) === text.charCodeAt(text.length - 1 - tail)) tail++
  return {head, tail}
}
