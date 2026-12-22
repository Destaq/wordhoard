import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {installClipboard} from '../src/editor.ts'

// Only the controls used by setupSpotify. The request layer, event handlers
// and Spotify client run unchanged, with both fetch destinations mocked.
class Control extends EventTarget {
  dataset: Record<string,string> = {}
  value = ''
  href = ''
  checked = false
  textContent = ''
  classList = {add(){},remove(){}}
  innerHTML = ''
  isConnected = true
  querySelector = node
  querySelectorAll(selector: string) {
    if (selector==='[data-spotify]') return [node('#goal-option')]
    if (selector==='a') return [...this.innerHTML.matchAll(/<a href="([^"]+)"/g)].map(([,href])=>
      Object.assign(node(href??''),{href}))
    return []
  }
  onclick?: (event: Event)=>void
  ontoggle?: (event: Event)=>void
  onsubmit?: (event: Event)=>void
  onchange?: (event: Event)=>void
  setAttribute() {}
  focus() {}
  insertAdjacentHTML(_: string,html: string) { this.innerHTML = html }
}
const nodes = new Map<string,Control>()
function node(selector: string): Control {
  let element = nodes.get(selector)
  if (!element) {
    element = new Control()
    nodes.set(selector,element)
  }
  return element
}
const modal = Object.assign(node('#modal'),{open:false})
const journalId = crypto.randomUUID()
const key = 'e'.repeat(64)

async function fixture(t: TestContext, poll?: Promise<void>) {
  nodes.clear()
  nodes.set('#modal',modal)
  // ui.ts keeps the dialog across fixtures. Release each tab's listeners.
  modal.addEventListener = (type,listener,options)=>{
    EventTarget.prototype.addEventListener.call(modal,type,listener,options)
    if (type==='close') t.after(()=>modal.removeEventListener(type,listener,options))
  }
  const offer = node('#spotify-offer')
  const client = '1234567890abcdef'.repeat(2)
  const local = new Map<string,string>(), session = new Map<string,string>()
  const calls: string[] = []
  const plays: (BodyInit|null|undefined)[] = []
  const pauses: Promise<void>[] = []
  const transfers: (BodyInit|null|undefined)[] = []
  const devices = [{id:'abc',name:'Mac',is_restricted:false},{id:'def',name:'Phone',is_restricted:false}]
  const player = {is_playing:true,device:{id:'abc'},item:{name:'<Rain>',artists:[{name:'Music'}]}}
  const deviceLabel = {hidden:true}
  Object.assign(node('#spotify-device'),{parentElement:deviceLabel})
  const clipboard = new Map<string,string>(), messages: object[] = []
  const bridge = {async postMessage(message: object) { messages.push(message); return true }}
  const login = {error:'',disconnectError:''}
  const checks: Response[] = []
  const status = {connected:true,pending:false,clientId:client,error:''}
  const location = {protocol:'http:',port:'7591',hash:'#key='+key,assign(url: string) { calls.push(url) }}
  const auth = 'https://accounts.spotify.com/authorize?state=example'
  const overrides = {
    document:Object.assign(new EventTarget(),{querySelector:node}),
    window:Object.assign(new EventTarget(),{webkit:{messageHandlers:{wordhoard:bridge}}}),
    location,history:{replaceState(){location.hash=''}},HTMLInputElement:Control,
    navigator:{clipboard:{async writeText(text: string) { clipboard.set('text/plain',text) }}},
    sessionStorage:{
      getItem(name: string) { return session.get(name) ?? null },
      setItem(name: string,value: string) { session.set(name,value) },
      removeItem(name: string) { session.delete(name) },
    },
    localStorage:{
      setItem(name: string,value: string) { local.set(name,value) },
      getItem(name: string) { return local.get(name) ?? null },
    },
    fetch:async (url: string,init: RequestInit)=>{
      const headers = new Headers(init.headers)
      const remote = url.startsWith('https://api.spotify.com/v1/me')
      assert.equal(headers.get('X-Wordhoard-Key'),remote ? null : key)
      assert.equal(headers.get('X-Wordhoard-Journal'),remote || url==='/api/health' ? null : journalId)
      assert.equal(headers.get('Authorization'),remote ? 'Bearer temporary' : null)
      assert.equal(init.redirect,'error')
      if (url==='/api/health') return Response.json({app:'wordhoard',journalId})
      if (url==='/api/entries') return Response.json({entries:[]})
      if (url==='/api/projects') return Response.json({projects:[]})
      if (url==='/api/settings') return Response.json({})
      calls.push(url)
      if (url==='/api/spotify/connect') {
        assert.equal(init.body,JSON.stringify({clientId:client}))
        if (login.error) return Response.json({error:login.error},{status:503})
        return Response.json({url:auth})
      }
      if (url==='/api/spotify/status') return checks.shift() ?? Response.json(status)
      if (url==='/api/spotify/token') return Response.json({accessToken:'temporary',expiresIn:90})
      if (url==='/api/spotify/disconnect') return login.disconnectError ?
        Response.json({error:login.disconnectError},{status:503}) : Response.json({connected:false})
      if (url.endsWith('/devices')) return Response.json({devices})
      if (url.endsWith('/me')) return Response.json({id:'me'})
      if (url.includes('/playlists?')) return Response.json({items:[{id:'list',name:'<Calm>',owner:{id:'me'}}]})
      if (url.endsWith('/player')) {
        if (init.method==='GET') {
          await poll
          return Response.json(player)
        }
        transfers.push(init.body)
        return new Response(null,{status:204})
      }
      if (url.endsWith('/play')) {
        plays.push(init.body)
        return new Response(null,{status:204})
      }
      if (url.endsWith('/pause')) {
        await pauses.shift()
        return new Response(null,{status:204})
      }
      assert.fail('Unexpected request')
    },
  }
  t.after(()=>{modal.open = false; modal.dispatchEvent(new Event('close'))})
  for (const [name,value] of Object.entries(overrides)) {
    const original = Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value,configurable:true})
    t.after(()=>{
      if (original) Object.defineProperty(globalThis,name,original)
      else Reflect.deleteProperty(globalThis,name)
    })
  }
  const tick = () => new Promise(resolve=>setTimeout(resolve,0))
  const {loadAll} = await import('../src/store.ts')
  await loadAll()
  const {setupSpotify} = await import('../src/spotify-ui.ts')
  const section = document.querySelector<HTMLElement>('#spotify-settings')
  assert.ok(section)
  return {setupSpotify,section,calls,local,offer,client,auth,tick,status,checks,clipboard,messages,login,plays,
    devices,player,deviceLabel,transfers,pauses}
}

test('Spotify setup links show one Premium note and Copy marks each build’s redirect URI as internal',async t=>{
  const {setupSpotify,section,calls,clipboard,messages} = await fixture(t)
  installClipboard()
  const code = Object.assign(node('.spotify-uri code'),{nodeType:1,closest:()=>null})
  const selection = {
    rangeCount:0, getRangeAt:()=>({commonAncestorContainer:code}), toString:()=>code.textContent,
    selectAllChildren(element: Element) { assert.equal(element,code); this.rangeCount = 1 },
    removeAllRanges() { this.rangeCount = 0 },
  }
  Object.assign(document,{getSelection:()=>selection,execCommand(command: string) {
    const clipboardData = {setData:(key: string,text: string)=>clipboard.set(key,text)}
    return !document.dispatchEvent(Object.assign(new Event(command,{cancelable:true}),{clipboardData}))
  }})
  const dashboard = 'https://developer.spotify.com/dashboard'
  const guide = 'https://developer.spotify.com/documentation/web-api/concepts/apps'
  for (const desktop of [false,true]) {
    setupSpotify(desktop).settings(section)
    const html = section.innerHTML
    const redirect = 'http://127.0.0.1:'+(desktop?'43821':'7591')+'/spotify/callback'
    assert.match(html,/<ol>.*Spotify Developer Dashboard.*Create app.*Give the app a name.*Web API.*redirect URI.*Copy.*Paste its.*Client ID.*below.*<\/ol>/s)
    assert.match(html,/Spotify’s guide/)
    assert.equal(html.split('Premium').length,2)
    assert.match(html,/Connect<\/button>\s*<small[^>]*>Playback controls need Spotify Premium/)
    assert.ok(html.includes('<code>'+redirect+'</code>'))
    code.textContent = redirect
    clipboard.clear()
    await node('#spotify-copy').onclick?.(new Event('click'))
    assert.equal(clipboard.get('text/plain'),redirect)
    assert.deepEqual(JSON.parse(clipboard.get('application/x-wordhoard') ?? 'null'),{markdown:redirect,definitions:''})
    for (const href of [dashboard,guide]) {
      assert.ok(html.includes('href="'+href+'" target="_blank" rel="noopener noreferrer"'))
      const click = new Event('click',{cancelable:true})
      await node(href).onclick?.(click)
      assert.equal(click.defaultPrevented,desktop)
    }
  }
  assert.deepEqual(messages,[{action:'spotifyLink',url:dashboard},{action:'spotifyLink',url:guide}])
  assert.deepEqual(calls,[])
})

test('a busy Mac callback port keeps the registered URI and Client ID in Settings',async t=>{
  const {setupSpotify,section,client,calls,tick,login} = await fixture(t)
  login.error = 'Port 43821 is in use. Close the other app and try again.'
  setupSpotify(true).settings(section)
  node('#spotify-client').value = client
  node('#spotify-connect').onsubmit?.(new Event('submit'))
  await tick()
  assert.ok(section.innerHTML.includes(login.error))
  assert.ok(section.innerHTML.includes('value="'+client+'"'))
  assert.match(section.innerHTML,/http:\/\/127\.0\.0\.1:43821\/spotify\/callback/)
  assert.deepEqual(calls,['/api/spotify/connect'])
})

test('browser sign-in stays in Settings if the launch key only exists in memory',async t=>{
  const {setupSpotify,section,client,calls,tick,local} = await fixture(t)
  const browser = setupSpotify(false)
  browser.settings(section)
  const saved = sessionStorage.getItem
  for (const read of [()=>null, ()=>'f'.repeat(64), ()=>{throw new Error('Storage blocked')}]) {
    sessionStorage.getItem = read
    node('#spotify-client').value = client
    node('#spotify-connect').onsubmit?.(new Event('submit'))
    await tick()
    assert.deepEqual(calls,[])
    assert.equal(local.has('ink:spotify-linked'),false)
    assert.match(section.innerHTML,/session storage/)
    assert.ok(section.innerHTML.includes('value="'+client+'"'))
  }
  // Storage may also disappear while the local connect request is pending.
  sessionStorage.getItem = saved
  node('#spotify-connect').onsubmit?.(new Event('submit'))
  sessionStorage.getItem = ()=>null
  await tick()
  assert.deepEqual(calls,['/api/spotify/connect'])
  assert.equal(local.has('ink:spotify-linked'),false)
})

test('Settings uses the right redirect and only local requests carry the launch key and journal ID',async t=>{
  const {setupSpotify,section,calls,local,offer,client,auth,tick,plays} = await fixture(t)
  const desktop = setupSpotify(true)
  desktop.settings(section)
  assert.match(section.innerHTML,/http:\/\/127\.0\.0\.1:43821\/spotify\/callback/)
  const browser = setupSpotify(false)
  browser.settings(section)
  assert.match(section.innerHTML,/http:\/\/127\.0\.0\.1:7591\/spotify\/callback/)
  browser.view('daily')
  browser.edit('insertText',true)
  browser.openPanel()
  assert.equal(browser.beforeAmbience(),undefined)
  assert.deepEqual(calls,[])
  const input = node('#spotify-client')
  input.value = client
  const form = node('#spotify-connect')
  sessionStorage.removeItem('ink:launch')
  form.onsubmit?.(new Event('submit'))
  await tick()
  assert.deepEqual(calls,['/api/spotify/connect',auth])
  assert.equal(sessionStorage.getItem('ink:launch'),key)
  assert.equal(sessionStorage.getItem('ink:spotify-login'),'1')

  // Spotify redirects this same tab to a clean app URL.
  const returned = setupSpotify(false)
  assert.equal(sessionStorage.getItem('ink:spotify-login'),null)
  returned.view('daily')
  await tick()
  returned.settings(section)
  assert.match(section.innerHTML,/Disconnect/)
  assert.equal(calls.at(-1),'/api/spotify/status')
  modal.open = true
  returned.openPanel()
  await tick()
  assert.match(node('.modal-body').innerHTML,/Music for daily pages/)
  assert.match(node('.spotify-track').innerHTML,/&lt;Rain&gt;.*Music/)
  assert.match(node('#spotify-device').innerHTML,/Mac.*Phone/)
  const picker = node('#spotify-playlist')
  assert.match(picker.innerHTML,/&lt;Calm&gt;/)
  Object.assign(picker,{value:'list'})
  picker.onchange?.(new Event('change'))
  assert.match(offer.innerHTML,/Play &lt;Calm&gt;/)
  assert.ok(!calls.some(url=>url.endsWith('/play')))
  await returned.command('spotify-start')
  assert.ok(calls.at(-1)?.endsWith('/play'))
  assert.deepEqual(plays,[JSON.stringify({context_uri:'spotify:playlist:list'})])
  assert.equal(offer.innerHTML,'')
  assert.doesNotMatch([...local.values()].join(' '),/temporary/)
  await returned.command('spotify-disconnect')
  const count = calls.length
  returned.edit('insertText',false)
  returned.openPanel()
  await returned.command('spotify-toggle')
  assert.equal(calls.length,count)
})

for (const action of ['typing','goal','leave']) {
  test('a browser reconnect replays '+action+' once after status confirms sign-in',async t=>{
    const {setupSpotify,local,tick,calls,plays} = await fixture(t)
    local.set('ink:spotify-linked','"pending"')
    sessionStorage.setItem('ink:spotify-login','1')
    local.set('ink:spotify',JSON.stringify({options:{typing:true,goal:true,leave:true},choices:{daily:{id:'list',name:'Calm'}}}))
    const tab = setupSpotify(false)
    tab.view('daily')
    tab.edit('insertText',action==='goal')
    if (action==='leave') tab.view()
    assert.deepEqual(calls,['/api/spotify/status'])
    await tick()
    await tab.command('spotify-disconnect')
    assert.deepEqual(plays,action==='typing' ? [JSON.stringify({context_uri:'spotify:playlist:list'})] : [])
    assert.equal(calls.filter(url=>url.endsWith('/pause')).length,action==='typing' ? 0 : 1)
  })
}

for (const outcome of ['failed','cancelled']) {
  test('a '+outcome+' reconnect discards startup actions before a later login',async t=>{
    const {setupSpotify,local,tick,status,calls} = await fixture(t)
    local.set('ink:spotify-linked','"pending"')
    sessionStorage.setItem('ink:spotify-login','1')
    local.set('ink:spotify',JSON.stringify({options:{goal:true}}))
    status.error = outcome==='failed' ? 'Spotify didn’t connect.' : ''
    const tab = setupSpotify(false)
    tab.view('daily')
    tab.edit('insertText',true)
    if (outcome==='cancelled') await tab.command('spotify-disconnect')
    await tick()
    status.error = ''
    local.set('ink:spotify-linked','true')
    window.dispatchEvent(Object.assign(new Event('storage'),{key:'ink:spotify-linked'}))
    await tick()
    await tab.command('spotify-disconnect')
    assert.equal(calls.filter(url=>url.endsWith('/status')).length,2)
    assert.ok(!calls.some(url=>url.endsWith('/pause')))
  })
}

test('opening Settings during startup cannot replace the pending status check with a setup probe',async t=>{
  const {setupSpotify,section,local,tick,calls,status} = await fixture(t)
  local.set('ink:spotify-linked','"pending"')
  sessionStorage.setItem('ink:spotify-login','1')
  status.connected = false
  const tab = setupSpotify(false)
  tab.settings(section)
  assert.doesNotMatch(section.innerHTML,/spotify-connect/)
  await tick()
  assert.match(section.innerHTML,/spotify-connect/)
  assert.deepEqual(calls,['/api/spotify/status'])
})

function assertUnknown(section: HTMLElement) {
  assert.match(section.innerHTML,/role="status">Couldn’t/)
  assert.match(section.innerHTML,/data-action="spotify-status"[^>]*>Retry</)
  assert.match(section.innerHTML,/data-action="spotify-disconnect"[^>]*>Disconnect</)
  assert.doesNotMatch(section.innerHTML,/spotify-connect|Client ID/)
}

test('an unavailable Spotify status keeps the saved link and lets Settings retry',async t=>{
  const {setupSpotify,section,local,tick,calls,checks} = await fixture(t)
  local.set('ink:spotify-linked','true')
  checks.push(Response.error(),Response.json({}))
  const tab = setupSpotify(false)
  await tick()
  tab.settings(section)
  assertUnknown(section)
  await tab.command('spotify-status')
  assertUnknown(section)
  assert.equal(local.get('ink:spotify-linked'),'true')
  await tab.command('spotify-status')
  assert.match(section.innerHTML,/Connection details/)
  assert.doesNotMatch(section.innerHTML,/Retry|spotify-connect/)
  assert.deepEqual(calls,Array(3).fill('/api/spotify/status'))
})

test('only a confirmed disconnect clears an unknown Spotify connection',async t=>{
  const {setupSpotify,section,local,tick,checks,login} = await fixture(t)
  local.set('ink:spotify-linked','true')
  checks.push(Response.error())
  const tab = setupSpotify(true)
  tab.settings(section)
  await tick()
  assertUnknown(section)
  login.disconnectError = 'Couldn’t update Spotify in Keychain.'
  await tab.command('spotify-disconnect')
  assertUnknown(section)
  assert.ok(section.innerHTML.includes(login.disconnectError))
  assert.equal(local.get('ink:spotify-linked'),'true')
  login.disconnectError = ''
  const checking = tab.command('spotify-status')
  await tab.command('spotify-disconnect')
  await checking
  assert.equal(local.get('ink:spotify-linked'),'false')
  assert.match(section.innerHTML,/spotify-connect/)
  assert.doesNotMatch(section.innerHTML,/Retry|Disconnect/)
})

test('after preferences are cleared, setup waits for a confirmed absence',async t=>{
  const {setupSpotify,section,checks,tick,status} = await fixture(t)
  checks.push(Response.error())
  const tab = setupSpotify(false)
  tab.settings(section)
  const details = Object.assign(node('details'),{open:true})
  details.ontoggle?.(new Event('toggle'))
  assert.match(section.innerHTML,/Checking Spotify connection/)
  assert.doesNotMatch(section.innerHTML,/spotify-connect/)
  await tick()
  assertUnknown(section)
  status.connected = false
  await tab.command('spotify-status')
  assert.match(section.innerHTML,/spotify-connect/)
  assert.doesNotMatch(section.innerHTML,/Retry|Disconnect/)
})

test('the only controllable player can take over from a restricted device',async t=>{
  const {setupSpotify,local,tick,devices,player,deviceLabel,transfers} = await fixture(t)
  local.set('ink:spotify-linked','true')
  devices.splice(1,1,{id:'speaker',name:'Speaker',is_restricted:true})
  player.device.id = 'speaker'
  const tab = setupSpotify(false)
  await tick()
  modal.open = true
  tab.openPanel()
  await tick()
  const picker = node('#spotify-device')
  assert.equal(deviceLabel.hidden,false)
  assert.match(picker.innerHTML,/Mac/)
  assert.doesNotMatch(picker.innerHTML,/Speaker/)
  assert.equal(picker.value,'')
  picker.value = 'abc'
  picker.onchange?.(new Event('change'))
  await tick()
  assert.deepEqual(transfers,[JSON.stringify({device_ids:['abc']})])
  assert.equal(deviceLabel.hidden,true)
})

test('the first key respects a manual Play or Pause from the Spotify toggle',async t=>{
  const {setupSpotify,local,tick,plays,calls} = await fixture(t)
  local.set('ink:spotify-linked','true')
  const list = {id:'list',name:'Calm'}
  local.set('ink:spotify',JSON.stringify({options:{typing:true},choices:{daily:list,book:list}}))
  const tab = setupSpotify(false)
  tab.view('daily')
  await tick()
  await tab.command('spotify-toggle')
  tab.edit('insertText',false)
  await tick()
  tab.view('book')
  await tab.command('spotify-toggle')
  tab.edit('insertText',false)
  await tick()
  await tab.command('spotify-disconnect')
  assert.equal(calls.filter(url=>url.endsWith('/pause')).length,1)
  assert.deepEqual(plays,[undefined])
})

for (const source of ['playlist','phone']) {
  test('Spotify playback from a '+source+' stops local sound in a hidden Wordhoard tab',async t=>{
    const {setupSpotify,local,tick} = await fixture(t)
    const prefix = crypto.randomUUID()
    Object.assign(window,{BroadcastChannel:class extends BroadcastChannel {
      constructor(name: string) {
        super(prefix+name)
        t.after(()=>this.close())
      }
    }})
    local.set('ink:spotify-linked','true')
    local.set('ink:spotify',JSON.stringify({choices:{daily:{id:'list',name:'Calm'}}}))
    Object.assign(document,{hidden:true})
    const other = setupSpotify(false)
    const stopped = Promise.withResolvers<void>()
    other.bindAmbience(stopped.resolve,()=>{})
    Object.assign(document,{hidden:false})
    const tab = setupSpotify(false)
    tab.view('daily')
    await tick()
    assert.equal(await other.beforeAmbience(),true)
    if (source==='playlist') assert.equal(await tab.command('spotify-start'),true)
    else tab.edit('insertText',false) // A poll discovers playback resumed outside Wordhoard.
    try {
      await Promise.race([stopped.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Rain still playing')),1000))])
    } finally { tab.view() }
  })
}

test('the storage fallback ignores an older poll from another tab but accepts fresh playback',async t=>{
  const poll = Promise.withResolvers<void>()
  const {setupSpotify,local,tick,calls} = await fixture(t,poll.promise)
  local.set('ink:spotify-linked','true')
  const rain = setupSpotify(false), tab = setupSpotify(false)
  let stops = 0
  rain.bindAmbience(()=>stops++,()=>{})
  tab.view('daily')
  await tick()
  tab.edit('insertText',false)
  await tick()
  assert.ok(calls.at(-1)?.endsWith('/player'))
  assert.equal(await rain.beforeAmbience(),true)
  poll.resolve()
  await tick()
  tab.view()
  const key = 'ink:spotify-playing'
  const deliver = () => window.dispatchEvent(Object.assign(new Event('storage'),{key,newValue:local.get(key)}))
  assert.ok(local.has(key))
  deliver()
  assert.equal(stops,0)
  await tab.command('spotify-toggle') // Pause, then resume.
  await tab.command('spotify-toggle')
  deliver()
  assert.equal(stops,1)
})

test('a poll during Rain’s pending pause cannot cancel Rain, but a queued Play still stops it',async t=>{
  const {setupSpotify,local,tick,pauses} = await fixture(t)
  local.set('ink:spotify-linked','true')
  local.set('ink:spotify',JSON.stringify({choices:{daily:{id:'list',name:'Calm'}}}))
  const rain = setupSpotify(false), tab = setupSpotify(false)
  const key = 'ink:spotify-playing'
  const deliver = () => window.dispatchEvent(Object.assign(new Event('storage'),{key,newValue:local.get(key)}))
  let stops = 0
  rain.bindAmbience(()=>stops++,()=>{})
  tab.view('daily')
  await tick()
  const pause = Promise.withResolvers<void>()
  pauses.push(pause.promise)
  const ready = rain.beforeAmbience()
  tab.edit('insertText',false)
  await tick()
  tab.view('book')
  assert.ok(local.has(key))
  deliver()
  assert.equal(stops,0)
  pause.resolve()
  assert.equal(await ready,true)
  deliver()
  assert.equal(stops,0)

  tab.view('daily')
  const slow = Promise.withResolvers<void>()
  pauses.push(slow.promise)
  const pending = tab.command('spotify-toggle')
  const play = tab.command('spotify-start')
  await tick()
  assert.equal(await rain.beforeAmbience(),true)
  slow.resolve()
  await pending
  assert.equal(await play,true)
  deliver()
  assert.equal(stops,1)
})

test('a stale tab merges only its playlist change and listens for storage updates',async t=>{
  const {setupSpotify,section,local,offer,tick} = await fixture(t)
  local.set('ink:spotify-linked','true')
  const tab = setupSpotify(false)
  tab.view('daily')
  await tick()
  modal.open = true
  tab.openPanel()
  await tick()
  const picker = node('#spotify-playlist')
  picker.value = 'list'
  picker.onchange?.(new Event('change'))
  const key = 'ink:spotify'
  const other = {name:'The woods',id:'book'}
  const daily = {name:'<Calm>',id:'list'}
  const options = {goal:true,leave:false,typing:false}
  // The other tab just chose a manuscript playlist. Its storage event is still queued.
  local.set(key,JSON.stringify({options,choices:{daily,manuscript:other}}))
  picker.value = ''
  picker.onchange?.(new Event('change'))
  assert.deepEqual(JSON.parse(local.get(key)??'null'),{options,choices:{manuscript:other}})
  local.set(key,JSON.stringify({options,choices:{daily,manuscript:other}}))
  window.dispatchEvent(Object.assign(new Event('storage'),{key}))
  assert.equal(picker.value,'list')
  assert.match(offer.innerHTML,/Play &lt;Calm&gt;/)
  await tab.command('spotify-start')
  modal.open = false
  modal.dispatchEvent(new Event('close'))
  tab.settings(section)
  const goal = node('#goal-option')
  goal.dataset.spotify = 'goal'
  goal.checked = true
  goal.addEventListener('change',event=>node('#spotify-settings').onchange?.(event))
  local.set(key,JSON.stringify({options:{...options,goal:false},choices:{daily}}))
  window.dispatchEvent(Object.assign(new Event('storage'),{key}))
  assert.equal(goal.checked,false)
  assert.equal(offer.innerHTML,'') // An unrelated change mustn't offer a playing playlist again.
  local.set(key,JSON.stringify({options:{...options,goal:false},choices:{daily,manuscript:other}}))
  goal.checked = true
  goal.dispatchEvent(new Event('change'))
  assert.deepEqual(JSON.parse(local.get(key)??'null'),{options,choices:{daily,manuscript:other}})
  await tab.command('spotify-disconnect')
})

test('a pending or failed browser reconnect cannot activate a saved credential',async t=>{
  const {setupSpotify,section,local,status,calls,tick} = await fixture(t)
  local.set('ink:spotify-linked','"pending"')
  status.pending = true
  const waiting = setupSpotify(false)
  await tick()
  waiting.settings(section)
  assert.match(section.innerHTML,/Finish signing in/)
  await waiting.command('spotify-disconnect')
  local.set('ink:spotify-linked','"pending"')
  status.pending = false
  status.error = 'Spotify didn’t connect. Try again.'
  sessionStorage.setItem('ink:spotify-login','1')
  const declined = setupSpotify(false)
  await tick()
  declined.settings(section)
  assert.match(section.innerHTML,/Spotify didn’t connect/)
  assert.match(section.innerHTML,/Reconnect/)
  await declined.command('spotify-toggle')
  assert.equal(calls.at(-1),'/api/spotify/status')
  assert.doesNotMatch(node('#toast').textContent,/Spotify connected/)
})
