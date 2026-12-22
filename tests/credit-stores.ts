import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {env} from 'node:process'
import {createInterface} from 'node:readline'
import type {TestContext} from 'node:test'

// Reuse the parity fixture and both real dispatchers. Each trial gets a
// fresh home. The two independent clients share only that SQLite journal.
export function stores(t:TestContext){
  const helper=`import json, sys
sys.path.insert(0, 'tests')
from test_native_store import StoreTestCase
case = StoreTestCase()
try:
    for line in sys.stdin:
        request = json.loads(line)
        if request == "end":
            break
        if request is None:
            case.doCleanups()
            targets = {home.name: send for home, send in case.stores()}
            print(json.dumps(list(targets)), flush=True)
        else:
            name, method, path, body = request
            print(json.dumps(targets[name](method,path,body)), flush=True)
finally:
    case.doCleanups()`
  const child=spawn(env.PYTHON||'python3',['-B','-c',helper],{env,stdio:['pipe','pipe','inherit']})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const closed=once(child,'close'),fetch=globalThis.fetch
  t.after(async()=>{globalThis.fetch=fetch;child.stdin.write('"end"\n');await closed})
  async function send<T>(data:unknown):Promise<T>{
    child.stdin.write(JSON.stringify(data)+'\n')
    const result=await lines.next()
    assert.ok(!result.done)
    return JSON.parse(result.value)
  }
  return async function each(run:(name:string)=>Promise<void>){
    for(const name of await send<string[]>(null)){
      globalThis.fetch=async(path,options)=>{
        const body=options?.body
        const reply=await send<{status:number,body:unknown}>([name,options?.method,path,typeof body==='string'?JSON.parse(body):null])
        return Response.json(reply.body,{status:reply.status})
      }
      await run(name)
    }
  }
}
