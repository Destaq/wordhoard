// Makes what the widgets show besides the writer's own numbers: each badge as a
// picture of its own, since a widget has too little memory for a whole sheet,
// and the ideas of Writing warm-up. Run by build-page.sh.
import { execFile } from 'node:child_process'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { promisify } from 'node:util'
import { PROMPTS } from '../src/prompts.ts'

const [root, out] = process.argv.slice(2), count = 68, side = 512, size = 400
mkdirSync(out + '/art', {recursive:true})
writeFileSync(out + '/ideas.json', JSON.stringify(PROMPTS.map(({id, category, text}) => ({id, category, text}))))

const made = file => { try { return statSync(file).mtimeMs } catch { return 0 } }
const jobs = Array.from({length:count}, (_, id) => id)
async function work() {
  for (let id; (id = jobs.shift()) !== undefined;) {
    const sheet = Math.floor(id / 16), cell = id % 16
    const from = `${root}/public/collection${sheet ? sheet + 1 : ''}.webp`, to = `${out}/art/${id}.heic`
    if (made(to) > Math.max(made(from), made(process.argv[1]))) continue
    // Two steps, since sips makes the sheet smaller before it cuts.
    const sips = (...args) => promisify(execFile)('/usr/bin/sips', args.map(String)), cut = `${out}/art/${id}.png`
    // With an offset of 0, sips cuts out the middle.
    await sips('-s', 'format', 'png', '-c', side, side, '--cropOffset', Math.max(1, Math.floor(cell / 4) * side), Math.max(1, cell % 4 * side), from, '--out', cut)
    await sips('-s', 'format', 'heic', '-s', 'formatOptions', 55, '-z', size, size, cut, '--out', to)
    rmSync(cut)
  }
}
await Promise.all(Array.from({length:Math.min(6, availableParallelism())}, work))
