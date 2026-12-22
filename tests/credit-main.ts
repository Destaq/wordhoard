import {execFileSync,spawnSync} from 'node:child_process'
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import type {TestContext} from 'node:test'

const main='320032867c74498acf03c385477f204f158feefd'
export const hasMain=spawnSync('git',['cat-file','-e',main],{encoding:'utf8'}).status===0

// Run the released editor and accounting together, including their own
// Markdown parser. Source distributions without Git history can skip this.
export async function mainFixture(t:TestContext){
  const dir=await mkdtemp(join(tmpdir(),'wordhoard-main-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(join(dir,'vendor/entities'),{recursive:true})
  await symlink(fileURLToPath(new URL('../node_modules',import.meta.url)),join(dir,'node_modules'),'dir')
  await writeFile(join(dir,'package.json'),'{"type":"module"}')
  const modules=['editor','journal','highlight','shortcuts','typed','types','markdown','blocks','references','prose','origins',
    'vendor/entities/decode','vendor/marked.esm']
  for(const file of [...modules.map(name=>name+'.ts'),'vendor/purify.es.mts'])
    await writeFile(join(dir,file),execFileSync('git',['show',main+':src/'+file],{encoding:'utf8'}))
  return dir
}
