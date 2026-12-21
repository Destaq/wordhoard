import { globSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

// Poll this small set of files so new modules and atomic editor saves are
// picked up even where native directory watchers are unavailable.
const inputs = ['src/**/*.ts', 'src/**/*.mts', 'tests/**/*.ts', 'scripts/*.ts',
  'desktop/SelfTest.ts', 'desktop/tsconfig.json', 'tsconfig*.json']
let previous = ''
function update() {
  const files = globSync(inputs).sort()
  const current = files.map(file => file + ':' + statSync(file, {throwIfNoEntry: false})?.mtimeMs).join('\n')
  if (current === previous) return
  previous = current
  const {error} = spawnSync('npm', ['run', 'build'], {stdio: 'inherit'})
  if (error) throw error
  console.log('Watching for changes…')
}

update()
setInterval(update, 750)
