import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { argv } from 'node:process'
import { fileURLToPath } from 'node:url'

// GitHub keeps only running totals, and page visits for 14 days. Save one line
// a day next to the repository. The app and the website report nothing.
const repo = 'repos/Destaq/wordhoard'
const folder = fileURLToPath(new URL('../../promo/', import.meta.url))
const header = 'date,new,updates,stars,views_14_days,visitors_14_days,releases,referrers\n'

export interface Release {
  tag_name: string
  assets: {name: string, download_count: number, digest: string | null}[]
}
// Releases with one file have no separate count of updates.
export interface Count { tag: string, fresh: number, updates: number | null, same: boolean }
export interface Visits {
  stars?: number, views?: {count: number, uniques: number}, referrers?: {referrer: string, uniques: number}[]
}

export function count({tag_name: tag, assets}: Release): Count {
  const main = assets.find(asset => /^Wordhoard\.(dmg|zip)$/.test(asset.name))
  const update = assets.find(asset => asset.name === 'Wordhoard-update.dmg')
  return {tag, fresh: main?.download_count ?? 0, updates: update?.download_count ?? null,
    same: !update || !!update.digest && update.digest === main?.digest}
}

const total = (item: Count) => item.fresh + (item.updates ?? 0)
const sum = (counts: Count[], value: (item: Count) => number) => counts.reduce((n, item) => n + value(item), 0)

// Downloads of the main and the update file of each release.
export interface Saved { date: string, files: Map<string, number[]> }

export function lastSaved(csv: string): Saved | undefined {
  const fields = csv.trim().split('\n').at(-1)!.split(',')
  if (!/^\d{4}-\d\d-\d\d$/.test(fields[0]!)) return
  // Each release is saved as tag:new+updates, without the plus when it has one file.
  return {date: fields[0]!, files: new Map((fields[6] ?? '').split(' ').filter(Boolean).map(item => {
    const [tag, numbers] = item.split(':')
    return [tag!, (numbers ?? '').split('+').map(Number)]
  }))}
}

export function csvLine(date: string, counts: Count[], {stars, views, referrers = []}: Visits): string {
  const releases = counts.map(item => item.tag + ':' + item.fresh + (item.updates === null ? '' : '+' + item.updates))
  const sources = referrers.map(item => item.referrer + ':' + item.uniques).join('; ').replaceAll('"', '""')
  return [date, sum(counts, item => item.fresh), sum(counts, item => item.updates ?? 0), stars ?? '',
    views?.count ?? '', views?.uniques ?? '', releases.join(' '), '"' + sources + '"'].join(',') + '\n'
}

export function report(counts: Count[], saved?: Saved): string {
  // A replaced file starts again at zero, and a removed release leaves the list.
  let gained = 0, lost = 0
  const gone = new Map(saved?.files)
  const since = (item: Count) => {
    const before = gone.get(item.tag) ?? []
    gone.delete(item.tag)
    let more = 0
    for (const [i, now] of [item.fresh, item.updates ?? 0].entries()) {
      const old = before[i] ?? 0
      if (now < old) lost += old
      more += now < old ? now : now - old
    }
    gained += more
    return '+' + more
  }
  const rows = [['Release', 'New', 'Updates', 'Total', saved ? 'Since ' + saved.date : '']]
  for (const item of counts) {
    rows.push([item.tag, String(item.fresh), String(item.updates ?? '-'), String(total(item)),
      saved ? since(item) : ''])
  }
  for (const files of gone.values()) lost += files.reduce((a, b) => a + b, 0)
  rows.push(['All', String(sum(counts, item => item.fresh)),
    counts.some(item => item.updates !== null) ? String(sum(counts, item => item.updates ?? 0)) : '-', String(sum(counts, total)),
    saved ? '+' + gained : ''])
  const lines = rows.map(([name, ...cells]) =>
    (name!.padEnd(9) + cells.map((cell, i) => cell.padStart(i < 3 ? 9 : 18)).join('')).trimEnd())
  lines.push('')
  if (counts.some(item => item.updates === null)) lines.push('Releases with - have one file, so New may include updates.')
  const first = counts.findLast(item => item.updates !== null)
  if (first) lines.push('New for ' + first.tag + ' includes updates from older versions.')
  if (lost) lines.push('GitHub no longer counts ' + lost + ' earlier downloads of files that were removed or replaced.')
  lines.push('Bots and your own downloads are counted too.')
  for (const item of counts) {
    if (!item.same) lines.push('WARNING: the two files of ' + item.tag + ' are not the same. Upload both again.')
  }
  return lines.join('\n')
}

// Traffic needs gh signed in to an account that can push to the repository.
function gh<T>(path: string): T | undefined {
  const {status, stdout} = spawnSync('gh', ['api', path], {encoding: 'utf8'})
  return status === 0 ? JSON.parse(stdout) as T : undefined
}

async function main() {
  const response = await fetch('https://api.github.com/' + repo + '/releases?per_page=100')
  if (!response.ok) throw new Error('GitHub answered ' + response.status + '. Try again later.')
  const counts = (await response.json() as Release[]).map(count)
  const file = folder + 'downloads.csv'
  const csv = existsSync(file) ? await readFile(file, 'utf8') : ''
  const saved = lastSaved(csv)
  console.log(report(counts, saved))

  const visits: Visits = {
    stars: gh<{stargazers_count: number}>(repo)?.stargazers_count,
    views: gh(repo + '/traffic/views'),
    referrers: gh(repo + '/traffic/popular/referrers'),
  }
  console.log()
  if (visits.stars !== undefined) console.log('Stars: ' + visits.stars)
  if (visits.views) {
    console.log('GitHub page, last 14 days: ' + visits.views.count + ' views, ' + visits.views.uniques + ' visitors')
    for (const item of visits.referrers ?? []) console.log('  from ' + item.referrer + ': ' + item.uniques)
  } else console.log('Sign in with gh auth login to see visits.')

  const date = new Date().toLocaleDateString('sv-SE')
  if (saved?.date === date) console.log('Already saved today in ' + file)
  else if (!existsSync(folder)) console.log('Not saved, because there is no folder ' + folder)
  else {
    await appendFile(file, (csv ? csv.endsWith('\n') ? '' : '\n' : header) + csvLine(date, counts, visits))
    console.log('Saved in ' + file)
  }
}

if (argv[1] === fileURLToPath(import.meta.url)) await main()
