// Run with node scripts/search-benchmark.ts. Use the same index and result
// payloads as the app. Timings include copying data across the worker boundary.
import { once } from 'node:events'
import { Worker, parentPort } from 'node:worker_threads'
import { buildIndex, searchIndex, type SearchDocument, type SearchPage } from '../src/search.ts'
import { shift } from '../src/journal.ts'

// 1,850 journal days and a 30-chapter, 150,000-word book. Generate the
// corpus once on the main thread so index timing excludes fixture setup.
function corpus() {
  const vocabulary = Array.from({length:30000}, (_, i) => 'word' + i)
  let seed = 23
  function paragraph() {
    const parts: string[] = []
    for (let i = 0; i < 99; i++) {
      seed = (seed * 16807) % 2147483647
      parts.push(i % 12 ? vocabulary[seed % vocabulary.length] ?? '' : 'the')
    }
    return parts.join(' ') + ' night.'
  }
  const docs: SearchDocument[] = []
  for (let i = 0; i < 1880; i++) {
    const day = i < 1850
    const destination = day ? {date:shift('2026-12-21', -i)} : {id:'novel', chapter:String(i), archived:false}
    const paragraphs = Array.from({length:day ? 10 : 50}, paragraph)
    if (i % 13 === 0) paragraphs[0] = paragraphs[0]?.replace(/^\S+ \S+ \S+/, 'A **silent** shore') ?? ''
    docs.push({...destination, title:day ? '' : 'Chapter ' + (i - 1849),
      text:paragraphs.join('\n\n'), updatedAt:new Date(2026, 11, 21 - i).getTime()})
  }
  return docs
}

if (parentPort) {
  const port = parentPort
  port.once('message', (docs: SearchDocument[]) => {
    const start = performance.now(), index = buildIndex(docs)
    port.postMessage(performance.now() - start)
    port.on('message', (query: string) => port.postMessage(searchIndex(index, query)))
  })
} else {
  const docs = corpus(), start = performance.now()
  const worker = new Worker(new URL(import.meta.url))
  try {
    worker.postMessage(docs)
    const [build] = await once<number>(worker, 'message')
    console.log('2M words, index / ready including startup (ms)', build.toFixed(1), (performance.now() - start).toFixed(1))
    for (const term of ['the', 'word28011', '"silent shore"', 'shore OR word789 -word1234', 'in:manuscripts night']) {
      const times: number[] = []
      let total = 0
      for (let i = 0; i < 21; i++) {
        const start = performance.now()
        worker.postMessage(term)
        const [page] = await once<SearchPage>(worker, 'message')
        times.push(performance.now() - start)
        total = page.total
      }
      times.sort((a,b) => a - b)
      console.log(term, total, 'documents, median / p95 round trip (ms)', times[10]?.toFixed(1), times[19]?.toFixed(1))
    }
  } finally { await worker.terminate() }
}
