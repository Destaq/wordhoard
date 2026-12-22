import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, {type TestContext} from 'node:test'

function install(t:TestContext,overrides:Record<string,unknown>){
  for(const [name,value] of Object.entries(overrides)){
    const original=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value,configurable:true})
    t.after(()=>{
      if(original)Object.defineProperty(globalThis,name,original)
      else Reflect.deleteProperty(globalThis,name)
    })
  }
}

test('a fresh launcher tab offers to open here after a recovery tab accepts the key',async t=>{
  const key='b'.repeat(64)
  const location=new URL('http://127.0.0.1:7590/#key='+key)
  class Button extends EventTarget {
    dataset={action:'use-tab'}
    closest(){return this}
  }
  const main={innerHTML:'',focus(){}}
  const document=Object.assign(new Button(),{
    documentElement:{dataset:{},style:{setProperty(){}}},
    querySelector:(selector:string)=>selector==='#main'?main:selector==='#editor'?null:new EventTarget(),
  })
  let offered:{key:string,id:string,type:string}|undefined
  class Channel {
    onmessage?:(event:MessageEvent)=>void
    postMessage(data:typeof offered){
      offered=data
      queueMicrotask(()=>this.onmessage?.(new MessageEvent('message',{data:{type:'accepted',id:data?.id}})))
    }
  }
  const overrides={
    document,window:Object.assign(new EventTarget(),{BroadcastChannel:Channel}),location,Element:Button,
    history:{replaceState(){location.hash=''}},navigator:{userAgent:'Mozilla/5.0'},
    fetch:async()=>{throw Error('Offline')},
  }
  install(t,overrides)
  await import('../src/app.ts?launch='+crypto.randomUUID())
  assert.equal(location.hash,'')
  assert.equal(offered?.type,'launch')
  assert.equal(offered?.key,key)
  assert.match(main.innerHTML,/already open in another tab/)
  assert.match(main.innerHTML,/Use this tab instead/)
  document.dispatchEvent(new Event('click'))
  await new Promise(resolve=>setTimeout(resolve,0))
  assert.match(main.innerHTML,/Couldn’t open your writing/)
})

test('the Mac guide does not promise interactive email links in Reading view', async () => {
  const guide = await readFile(new URL('../desktop/README.md', import.meta.url), 'utf8')
  const check = guide.split(/\n\d+\. /).find(step => step.includes('mailto:'))
  assert.match(check ?? '', /plain text/i)
  assert.doesNotMatch(check ?? '', /link editor|mail app opens/i)
})

// Let the actual app bootstrap reach its failed initial fetch on each origin.
for (const [url,userAgent,desktop,folderError] of [
  ['http://127.0.0.1:7590/', 'Mozilla/5.0', false],
  ['http://127.0.0.1:7591/', 'Mozilla/5.0', false, 'journal.sqlite3 is read-only. Allow writing to this file before restarting Wordhoard.'],
  ['wordhoard://app/', 'Mozilla/5.0', true],
  ['http://127.0.0.1:7517/', 'Mozilla/5.0 Wordhoard', true],
  ['wordhoard://app/index.html', 'Mozilla/5.0', true, 'Missing journal in <private>. Newest backup is backups/2024-02-29.json.'],
] as const) {
  test('startup failure offers the right recovery steps on '+url, async t => {
    const rendered=Promise.withResolvers<string>()
    const main={set innerHTML(html: string){rendered.resolve(html)},focus(){}}
    const document=Object.assign(new EventTarget(), {
      documentElement:{dataset:{theme:''},style:{setProperty(){}}},
      querySelector:(selector: string)=>selector==='#main'?main:new EventTarget(),
    })
    const overrides={
      localStorage:{getItem:(key:string)=>key==='ink:theme'?'"night"':null},
      document, window:new EventTarget(), location:new URL(url), navigator:{userAgent},
      fetch:async ()=>{
        if(folderError)return Response.json({error:folderError},{status:500})
        throw new Error('<offline>')
      },
    }
    install(t,overrides)
    await import('../src/theme.ts?origin='+encodeURIComponent(url))
    assert.equal(document.documentElement.dataset.theme,'night')
    await import('../src/app.ts?origin='+encodeURIComponent(url))
    const html=await rendered.promise
    assert.equal(document.documentElement.dataset.theme,'night')
    assert.match(html,/class="emblem"/)
    assert.match(html,/<h1>Couldn’t open your writing<\/h1>/)
    assert.match(html,/data-action="reopen"\s*>Try again/)
    assert.doesNotMatch(html,/offline/)
    if(desktop){
      if(folderError)assert.match(html,/&lt;private&gt;.*backups\/2024-02-29.json/)
      else assert.match(html,/reopen it/i)
      assert.doesNotMatch(html,/local server|Open Wordhoard\.command/)
    }else if(folderError)assert.ok(html.includes(folderError))
    else assert.match(html,/Double-click Open Wordhoard\.command for a fresh link\./)
  })
}
