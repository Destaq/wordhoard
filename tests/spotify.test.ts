import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {SpotifyApi, SpotifyError, type Device, type Playback} from '../src/spotify-api.ts'
import {spotifySession} from '../src/spotify.ts'

const daily = {name:'Early light',id:'sun'}
const book = {name:'Forest',id:'trees'}
const state = {playing:false,title:'Prelude',artist:'Piano',cover:'',deviceId:'phone'}
const tick = () => new Promise(resolve=>setTimeout(resolve,0))

function fixture(t: TestContext, initial?: unknown, stop?: ()=>void, restoring=false) {
  const log: string[] = []
  let saved = initial
  const session = spotifySession(initial,{
    save(value) { saved = structuredClone(value) },
    update() {},
    reconnect() { log.push('reconnect') },
    notify(text) { log.push(text) },
    stopAmbience() { log.push('stop ambience'); stop?.() },
  },restoring)
  const remote = {
    async playback(): Promise<Playback> { log.push('poll'); return {...state} },
    async devices(): Promise<Device[]> { log.push('devices'); return [] },
    async playlists() { log.push('playlists'); return [daily,book] },
    async find() { log.push('find'); return [{...book,detail:'Playlist'}] },
    async control(action: string,device?: string,id?: string) { log.push([action,device,id].filter(Boolean).join(' ')) },
    async transfer(id: string) { log.push('transfer '+id) },
    close() { log.push('close') },
  }
  t.after(()=>session.connect())
  return {session,remote,log,get saved(){return saved}}
}

test('playlist choices survive reopening and stay separate for pages and each manuscript',async t=>{
  const first = fixture(t)
  first.session.view('daily')
  first.session.choose(daily)
  first.session.view('manuscript-1')
  first.session.choose(book)
  const {session,log,remote} = fixture(t,first.saved)
  session.connect(remote)
  session.view('daily')
  assert.deepEqual(session.offer,daily)
  assert.deepEqual(log,[])
  await session.startPlaylist()
  assert.deepEqual(log,['play sun','stop ambience'])
  assert.equal(session.offer,undefined)
  session.view('manuscript-1')
  assert.deepEqual(session.offer,book)
  session.view('manuscript-2')
  assert.equal(session.choice,undefined)
  await session.startPlaylist()
  assert.equal(log.length,2)
  session.view('manuscript-1')
  session.choose()
  session.view('daily')
  assert.deepEqual(session.choice,daily)
  session.view('manuscript-1')
  assert.equal(session.choice,undefined)
})

test('all actions start off and edits, goals and navigation never control playback by default',async t=>{
  const {session,remote,log} = fixture(t)
  session.connect(remote)
  assert.deepEqual(session.options,{typing:false,leave:false,goal:false})
  session.view('daily')
  session.choose(daily)
  session.edit('insertText',false)
  session.edit('insertText',true)
  session.view()
  await tick()
  assert.deepEqual(log,['poll'])
})

test('start on typing once per writing, skip paste, preserve across chapters and respect manual play',async t=>{
  const {session,remote,log} = fixture(t)
  session.connect(remote)
  session.setOption('typing',true)
  session.view('book')
  session.choose(book)
  session.edit('insertFromPaste',false)
  session.edit('insertFromDictation',false)
  session.edit('deleteContentBackward',false)
  await tick()
  assert.deepEqual(log,['poll'])
  session.edit('insertText',false)
  session.view('book')
  session.edit('insertText',false)
  session.view('daily')
  session.choose(daily)
  session.edit('insertCompositionText',false)
  await tick()
  session.view('book')
  await session.startPlaylist()
  session.edit('insertText',false)
  await tick()
  assert.deepEqual(log.filter(x=>x.startsWith('play ')),['play trees','play sun','play trees'])
})

test('a device error leaves playlists available and the picker can retry without polling',async t=>{
  const {session,remote,log} = fixture(t)
  const devices = remote.devices
  remote.devices = async () => { throw new SpotifyError('other','Couldn’t read devices.') }
  session.connect(remote)
  session.activity(true,true,true)
  await tick()
  assert.deepEqual(session.playlists,[daily,book])
  assert.equal(session.retryLists,true)
  assert.match(session.message,/devices/)
  remote.devices = devices
  await session.loadLists()
  assert.equal(session.retryLists,false)
  assert.equal(session.message,'')
  assert.deepEqual(log,['poll','playlists','devices','playlists'])
})

test('a search that fails after reconnecting leaves the new connection alone',async t=>{
  const {session,remote,log} = fixture(t)
  assert.deepEqual(await session.find('rain'),[])
  let fail: (error: Error)=>void = ()=>{}
  session.connect({...remote,find:()=>new Promise((_,reject)=>{ fail = reject })})
  const search = session.find('rain')
  session.connect(remote)
  fail(new SpotifyError('reconnect','Reconnect Spotify in Settings.'))
  assert.deepEqual(await search,[])
  assert.equal(session.connected,true)
  assert.equal(log.includes('reconnect'),false)
  assert.equal((await session.find('rain'))[0]?.id,'trees')
})

test('reconnecting with the sound panel open reloads both pickers without reopening it',async t=>{
  const {session,remote,log} = fixture(t)
  session.connect(remote)
  session.activity(true,true,true)
  await tick()
  session.connect(undefined,true)
  session.connect({...remote,devices:async()=>[{id:'phone',name:'Phone',active:true}]})
  await tick()
  assert.deepEqual(session.playlists,[daily,book])
  assert.equal(session.devices[0]?.id,'phone')
  assert.equal(log.filter(x=>x==='playlists').length,2)
})

test('a newer playback poll on a paused phone takes precedence over an inactive speaker',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date()})
  const {session,remote,log} = fixture(t,{choices:{daily}})
  remote.playback = async () => ({...state,deviceId:''})
  remote.devices = async () => [{id:'speaker',name:'Speaker',active:false}]
  session.connect(remote)
  session.view('daily')
  session.activity(true,true,true)
  await tick()
  session.activity(false,true,true)
  remote.playback = async () => ({...state})
  t.mock.timers.tick(15000)
  session.edit('insertText',false)
  await tick()
  assert.equal(session.track?.deviceId,'phone')
  await session.startPlaylist()
  assert.deepEqual(log,['playlists','play sun','stop ambience'])
})

test('the sole inactive device is checked before use and rediscovered if it goes away',async t=>{
  const {session,remote,log} = fixture(t)
  remote.playback = async () => ({...state,deviceId:''})
  const ids = ['old','mac','phone']
  remote.devices = async () => [{id:ids.shift()??'',name:'Player',active:false}]
  const api = new SpotifyApi(async()=>({accessToken:'test',expiresIn:60}),async url=>{
    const device = new URL(String(url)).searchParams.get('device_id')
    log.push('play '+device)
    if (device!=='phone') return Response.json({error:{reason:'DEVICE_NOT_FOUND'}},{status:404})
    return new Response(null,{status:204})
  })
  session.connect({...remote,control:api.control.bind(api)})
  session.activity(true,true,true)
  await tick()
  await session.control('play')
  assert.deepEqual(log,['playlists','play mac','play phone','stop ambience'])
  assert.equal(session.track?.deviceId,'phone')
})

test('Play and Start playlist target the only available device when none is active',async t=>{
  const {session,remote,log} = fixture(t)
  remote.playback = async () => ({...state,deviceId:''})
  remote.devices = async () => [{id:'mac',name:'Mac',active:false}]
  session.connect(remote)
  session.view('daily')
  session.choose(daily)
  session.activity(true,true,true)
  await tick()
  await session.control('play')
  assert.ok(log.includes('play mac'))
  session.connect(remote)
  await session.loadLists()
  await session.startPlaylist()
  assert.ok(log.includes('play mac sun'))
})

test('the playlist offer can find a sole inactive player before the sound panel opens',async t=>{
  const {session,remote,log} = fixture(t,{choices:{daily}})
  remote.devices = async () => {
    log.push('devices')
    return [{id:'mac',name:'Mac',active:false}]
  }
  remote.control = async (action,device,id) => {
    log.push([action,device,id].filter(Boolean).join(' '))
    if (!device) throw new SpotifyError('device','No active device')
  }
  session.connect(remote)
  session.view('daily')
  await session.startPlaylist()
  assert.deepEqual(log,['play sun','devices','play mac sun','stop ambience'])
  assert.equal(session.track?.deviceId,'mac')
})

test('an untargeted play never guesses between several inactive devices',async t=>{
  const {session,remote,log} = fixture(t)
  remote.devices = async () => [{id:'mac',name:'Mac',active:false},{id:'phone',name:'Phone',active:false}]
  remote.control = async () => { log.push('play'); throw new SpotifyError('device','No active device') }
  session.connect(remote)
  await session.control('play')
  assert.equal(session.devices.length,2)
  assert.equal(session.message,'No active device')
  assert.deepEqual(log,['play','No active device'])
})

test('the two pause options work independently and a goal on the first key wins over play',async t=>{
  const {session,remote,log} = fixture(t)
  session.connect(remote)
  session.setOption('goal',true)
  session.setOption('typing',true)
  session.view('daily')
  session.choose(daily)
  session.edit('insertText',true)
  session.view()
  await tick()
  assert.deepEqual(log,['poll','pause'])
  session.setOption('goal',false)
  session.setOption('leave',true)
  session.view('book')
  session.edit('insertText',true)
  session.view('daily')
  session.view('') // Reading yesterday's page is still in Write.
  await tick()
  assert.equal(log.length,2)
  session.view()
  session.view()
  await tick()
  assert.deepEqual(log,['poll','pause','pause'])
})

const auto = {options:{typing:true,leave:true,goal:true},choices:{daily}}

test('the first keystroke during startup starts the saved playlist once without a second key',async t=>{
  const {session,remote,log} = fixture(t,auto,undefined,true)
  session.view('daily')
  session.edit('insertText',false)
  session.connect(remote)
  await tick()
  assert.deepEqual(log,['poll','play sun','stop ambience'])
  session.edit('insertText',false)
  await tick()
  assert.equal(log.length,3)
})

test('leaving Write during startup replaces a pending start with one pause',async t=>{
  const {session,remote,log} = fixture(t,auto,undefined,true)
  session.view('daily')
  session.edit('insertText',false)
  session.view()
  session.connect(remote)
  await tick()
  assert.deepEqual(log,['pause'])
})

test('navigation, reaching the goal, local sounds and disconnect cancel a pending start',async t=>{
  for (const action of ['switch','goal','rain','disconnect']) {
    const {session,remote,log} = fixture(t,auto,undefined,true)
    session.view('daily')
    session.edit('insertText',false)
    if (action==='switch') session.view('book')
    if (action==='goal') session.goalReached()
    if (action==='rain') await session.beforeAmbience(()=>true)
    if (action==='disconnect') session.connect()
    session.connect(remote)
    await tick()
    assert.deepEqual(log.filter(x=>x!=='poll'),action==='goal' ? ['pause'] : [],action)
  }
})

test('ambience requests a pause even if the previous poll saw Spotify paused',async t=>{
  const {session,remote,log} = fixture(t)
  session.connect(remote)
  session.activity(true,true,true)
  await tick()
  assert.equal(session.track?.playing,false)
  assert.equal(await session.beforeAmbience(),true)
  assert.equal(log.at(-1),'pause')
  remote.control = async () => { throw new SpotifyError('other','Pause failed.') }
  assert.equal(await session.beforeAmbience(),false)
  session.activity(false,true,true)
  session.connect(remote)
  remote.control = async () => { throw new SpotifyError('premium','Spotify Premium required.') }
  assert.equal(await session.beforeAmbience(),false)
})

test('only an explicit no-device response confirms that no player is active',async t=>{
  const {session} = fixture(t)
  const replies = ['NO_ACTIVE_DEVICE','UNKNOWN']
  session.connect(new SpotifyApi(async()=>({accessToken:'test',expiresIn:60}),async()=>
    Response.json({error:{reason:replies.shift()}},{status:404})))
  assert.equal(await session.beforeAmbience(),true)
  assert.equal(await session.beforeAmbience(),false)
})

// Exercise the actual sound picker, recording and Spotify controllers together.
// Each Rain passage must reach AudioBufferSourceNode.start on an open context.
async function soundPicker(t: TestContext) {
  let stop = () => {}
  const f = fixture(t,undefined,()=>stop())
  const audio = {closed:true,starts:0,confirm:false,prompts:0}
  class Context {
    currentTime = 0
    async resume() { audio.closed = false }
    async close() { audio.closed = true }
    async decodeAudioData() { return {duration:30} }
    createGain() {
      return {gain:{setTargetAtTime() {},setValueCurveAtTime() {}},connect() {},disconnect() {}}
    }
    createBufferSource() {
      return {connect(node: GainNode) { return node }, start() { audio.starts++ }, stop() {}}
    }
  }
  const node = {
    classList:{toggle() {}}, setAttribute() {}, insertAdjacentHTML() {}, addEventListener() {},
    querySelector() { return this }, querySelectorAll:()=>[],
  }
  const overrides = {
    window:Object.assign(new EventTarget(),{
      AudioContext:Context,
      confirm() { audio.prompts++; return audio.confirm },
    }),
    document:{...node,createElement:()=>({dataset:{}})},
    fetch:async () => new Response(new ArrayBuffer(10)),
  }
  t.after(()=>stop())
  for (const [key,value] of Object.entries(overrides)) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{
      if (original) Object.defineProperty(globalThis,key,original)
      else Reflect.deleteProperty(globalThis,key)
    })
  }
  const {setupTools} = await import('../src/tools.ts')
  const tools = setupTools({
    getTotal:()=>0,setPrompt() {},
    spotify:{beforeAmbience:f.session.beforeAmbience,bindAmbience(fn) { stop = fn },openPanel() {},playing:''},
  })
  f.session.connect(f.remote)
  function select(track='0') {
    const button = document.createElement('button')
    button.dataset.track = track
    return tools('tool-track',button)
  }
  return {...f,audio,select}
}

test('an expired authorization during Pause never starts Rain without confirmation',async t=>{
  const {session,remote,select,audio} = await soundPicker(t)
  await session.control('play')
  remote.control = async () => { throw new SpotifyError('reconnect','Expired') }
  await select()
  assert.equal(audio.starts,0)
  assert.equal(session.connected,false)
  assert.equal(session.track?.playing,true)
  await select()
  assert.equal(audio.starts,0)
  session.connect()
  await select()
  assert.ok(audio.starts>0)
})

test('a late Spotify Play leaves the newer Rain selection running after Pause',async t=>{
  const {session,remote,log,select,audio} = await soundPicker(t)
  const playing = Promise.withResolvers<void>()
  remote.control = async action => {
    log.push(action)
    if (action==='play') await playing.promise
  }
  session.view('daily')
  session.choose(daily)
  const play = session.startPlaylist()
  await tick()
  const ambient = select()
  await tick()
  assert.deepEqual(log,['play'])
  assert.equal(audio.starts,0)
  playing.resolve()
  await play
  await ambient
  assert.ok(audio.starts>0)
  assert.equal(audio.closed,false)
  assert.deepEqual(log,['play','pause'])
  assert.equal(session.track?.playing,false)
  await session.control('play')
  assert.equal(audio.closed,true)
  remote.control = async () => { throw new SpotifyError('premium','Spotify Premium required.') }
  assert.equal(await session.beforeAmbience(),false)
  assert.match(session.message,/Premium/)
})

test('a poll sent before Rain was selected cannot stop its new audio context',async t=>{
  const {session,remote,select,audio} = await soundPicker(t)
  remote.playback = async () => ({...state,playing:true})
  session.activity(true,true,true)
  await select()
  assert.ok(audio.starts>0)
  assert.equal(audio.closed,false)
  assert.equal(session.track?.playing,false)
})

test('offline Rain waits for confirmation and switching local sounds does not ask again',async t=>{
  const {session,select,audio,log} = await soundPicker(t)
  await session.control('play')
  session.activity(true,true,false)
  await select()
  assert.equal(audio.starts,0)
  audio.confirm = true
  await select()
  const starts = audio.starts
  assert.ok(starts>0)
  await select('1')
  assert.ok(audio.starts>starts)
  assert.equal(audio.prompts,2)
  assert.deepEqual(log,['play','stop ambience'])
  await select('1') // Stop the local sound. Spotify could resume independently.
  const stopped = audio.starts
  audio.confirm = false
  await select()
  assert.equal(audio.starts,stopped)
  assert.equal(audio.prompts,3)
})

test('offline with unknown playback needs confirmation too',async t=>{
  const {session,select,audio} = await soundPicker(t)
  session.activity(true,true,false)
  await select()
  assert.equal(audio.starts,0)
  assert.equal(audio.prompts,1)
})

test('polling is limited to a visible panel or active writing, with back-off across close and reopen',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date()})
  const {session,remote,log} = fixture(t)
  const polls = () => log.filter(item=>item==='poll').length
  session.connect(remote)
  session.view('daily')
  assert.equal(polls(),0)
  session.activity(true,false,true)
  session.activity(true,true,false)
  assert.deepEqual(log,[])
  session.activity(true,true,true)
  await tick()
  assert.equal(polls(),1)
  session.activity(false,true,true)
  t.mock.timers.tick(14999)
  session.activity(true,true,true)
  assert.equal(polls(),1)
  session.activity(false,true,true)
  t.mock.timers.tick(1)
  session.edit('insertText',false)
  await tick()
  assert.equal(polls(),2)
  session.activity(false,false,true)
  t.mock.timers.tick(15000)
  session.edit('insertText',false)
  assert.equal(polls(),2)
  remote.playback = async () => { log.push('poll'); throw new SpotifyError('other','Try later.') }
  session.activity(false,true,true)
  await tick()
  assert.equal(polls(),3)
  t.mock.timers.tick(29999)
  session.activity(false,true,true)
  assert.equal(polls(),3)
  remote.playback = async () => { log.push('poll'); throw new SpotifyError('rate','Wait.',90) }
  t.mock.timers.tick(1)
  session.activity(false,true,true)
  await tick()
  assert.equal(polls(),4)
  t.mock.timers.tick(89999)
  session.activity(false,true,true)
  assert.equal(polls(),4)
  t.mock.timers.tick(1)
  session.activity(false,true,true)
  await tick()
  assert.equal(polls(),5)
  t.mock.timers.tick(180000)
  session.activity(false,true,true)
  assert.equal(polls(),5)
})

test('disconnect drops late replies and stops all Spotify work, including automatic actions',async t=>{
  const {session,remote,log} = fixture(t)
  const response = Promise.withResolvers<Playback>()
  remote.playback = () => response.promise
  session.connect(remote)
  session.view('daily')
  session.choose(daily)
  for (const key of ['typing','goal','leave'] as const) session.setOption(key,true)
  session.edit('insertFromPaste',false)
  session.connect()
  response.resolve({...state,playing:true})
  session.activity(true,true,true)
  session.edit('insertText',false)
  session.edit('insertText',true)
  session.beforeAmbience()
  await session.startPlaylist()
  await session.control('next')
  session.view()
  await tick()
  assert.equal(session.track,undefined)
  assert.equal(session.offer,undefined)
  assert.deepEqual(log,['close'])
})

test('nonrecoverable tokens stop polling and ask to reconnect once',async t=>{
  const {session,remote,log} = fixture(t)
  remote.playback = async () => { throw new SpotifyError('reconnect','Expired') }
  session.connect(remote)
  session.view('daily')
  session.edit('insertText',false)
  await tick()
  session.edit('insertText',false)
  session.activity(true,true,true)
  assert.equal(session.connected,false)
  assert.deepEqual(log,['close','reconnect'])
})
