export function pageDate(date: Date) {
  const n = date.getDate()
  const suffix = n >= 11 && n <= 13 ? 'th' : ['','st','nd','rd'][n % 10] || 'th'
  return date.toLocaleDateString('en-US', {weekday:'long', month:'long', day:'numeric'}) + suffix
}

// Tokenizer copied from the app's src/journal.ts so the site can run on its own.
const words = (text: string): string[] => text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[’'‐‑-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu) || []
export const wordCount = (text: string) => words(text).length

export function countLabel(count: number) {
  return count.toLocaleString('en-US') + (count === 1 ? ' word' : ' words')
}
