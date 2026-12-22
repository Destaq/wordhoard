import {STOPWORDS} from './flow/nlp-wordlists.ts'

interface MonthWords {
  count: number
  examples: string[]
}

export interface JournalVocabulary {
  journalCounts: Map<string,number>
  vocabulary: Map<string,MonthWords>
}

// The badge worker already visits daily pages in date order. Keep the first
// appearance of each word there and return just a few examples per month.
export class Vocabulary {
  private seen=new Set<string>()
  readonly report: JournalVocabulary={journalCounts:new Map(),vocabulary:new Map()}

  record(date: string, {size,vocabulary}: {size:number,vocabulary:Set<string>}) {
    this.report.journalCounts.set(date,size)
    if (!vocabulary.size) return
    const month=date.slice(0,7)
    const row=this.report.vocabulary.get(month) ?? {count:0,examples:[]}
    for (const word of vocabulary) {
      if (this.seen.has(word)) continue
      this.seen.add(word)
      row.count++
      if (row.examples.length<4 && word.length<=32 && /\p{L}/u.test(word) && !STOPWORDS.has(word)) row.examples.push(word)
    }
    this.report.vocabulary.set(month,row)
  }
}
