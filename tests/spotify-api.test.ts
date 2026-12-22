import assert from 'node:assert/strict'
import test from 'node:test'
import {SpotifyApi,SpotifyError} from '../src/spotify-api.ts'

const empty=()=>new Response(null,{status:204})
const error=(status: number,reason='')=>Response.json({error:{reason}},{status})
const base='https://api.spotify.com/v1'
const root=base+'/me'

function fixture(...responses: Response[]) {
  const calls: {url: string, options: RequestInit}[]=[]
  let tokens=0
  const api=new SpotifyApi(async()=>({accessToken:'test-'+(++tokens),expiresIn:60}),async(input,options={})=>{
    calls.push({url:String(input),options})
    const response=responses.shift()
    if(!response)throw new TypeError('Offline')
    return response
  },[0,0])
  return {api,calls,get tokens(){return tokens}}
}

async function failure(request: Promise<unknown>,kind: SpotifyError['kind']) {
  try{await request}
  catch(error){
    assert.ok(error instanceof SpotifyError)
    assert.equal(error.kind,kind)
    return error
  }
  assert.fail('Expected a Spotify error')
}

test('controls send only Spotify credentials and the selected device and playlist', async()=>{
  const {api,calls}=fixture(empty(),empty(),empty(),empty(),empty(),empty())
  await api.control('play','a&b','abc')
  await api.control('pause')
  await api.control('play')
  await api.control('previous')
  await api.control('next')
  await api.transfer('phone')
  assert.deepEqual(calls.map(({url,options})=>[url,options.method,options.body]),[
    [root+'/player/play?device_id=a%26b','PUT','{"context_uri":"spotify:playlist:abc"}'],
    [root+'/player/pause','PUT',undefined],
    [root+'/player/play','PUT',undefined],
    [root+'/player/previous','POST',undefined],
    [root+'/player/next','POST',undefined],
    [root+'/player','PUT','{"device_ids":["phone"]}'],
  ])
  for(const {options} of calls){
    const headers=new Headers(options.headers)
    assert.equal(headers.get('Authorization'),'Bearer test-1')
    assert.equal(headers.get('X-Wordhoard-Key'),null)
    assert.equal(headers.get('Content-Type'),options.body?'application/json':null)
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.cache,'no-store')
  }
})

test('Premium and no-device errors leave now playing available and only allow Spotify artwork', async()=>{
  const cover='https://i.scdn.co/image/thumb'
  const track={is_playing:true,device:{id:'phone'},item:{name:'Morning',artists:[{name:'A'},{name:'B'}],
    album:{images:[{url:'https://i.scdn.co/image/large'},{url:cover}]}}}
  const {api}=fixture(error(403,'PREMIUM_REQUIRED'),Response.json(track),error(404,'NO_ACTIVE_DEVICE'),
    Response.json({is_playing:false,item:{images:[{url:'https://i.scdn.co.example/image'}]}}),empty())
  assert.match((await failure(api.control('play'),'premium')).message,/Spotify Premium/)
  assert.deepEqual(await api.playback(),{playing:true,deviceId:'phone',title:'Morning',artist:'A, B',cover})
  assert.equal((await failure(api.control('next'),'device')).message,'Open Spotify on a device, then try again')
  assert.equal((await api.playback()).cover,'')
  assert.deepEqual(await api.playback(),{playing:false,deviceId:'',title:'',artist:'',cover:''})
  await failure(api.playback(),'offline')
})

test('lists available devices with owned and followed playlists across pages, ignoring returned URLs', async()=>{
  const {api,calls}=fixture(Response.json({devices:[
    {id:'A',name:'Phone',is_active:true},{id:'B',name:'Mac'},{id:'C',is_restricted:true,name:'Speaker'},{id:null},
  ]}),Response.json({items:[
    {id:'1',name:'First',owner:{id:'writer'}},{id:'2',name:'Followed',owner:{id:'someone'}},null,
  ],next:'https://example.com/'}),Response.json({items:[{id:'3',name:'Last',owner:{id:'writer'}}],next:null}))
  assert.deepEqual(await api.devices(),[{id:'A',name:'Phone',active:true},{id:'B',name:'Mac',active:false}])
  assert.deepEqual(await api.playlists(),[{id:'1',name:'First'},{id:'2',name:'Followed'},{id:'3',name:'Last'}])
  assert.deepEqual(calls.map(c=>c.url),[root+'/player/devices',
    root+'/playlists?limit=50&offset=0',root+'/playlists?limit=50&offset=3'])
})

test('a read retries a brief outage, but controls are never repeated', async()=>{
  const client=fixture(error(503),error(502),Response.json({devices:[]}))
  assert.deepEqual(await client.api.devices(),[])
  assert.equal(client.calls.length,3)
  const down=fixture(error(503),error(503),error(503),empty())
  await failure(down.api.playback(),'offline')
  assert.equal(down.calls.length,3)
  const control=fixture(error(503),empty())
  await failure(control.api.control('next'),'offline')
  assert.equal(control.calls.length,1)
})

test('search returns playlists, albums and artists, and each one can be played', async()=>{
  const {api,calls}=fixture(Response.json({
    playlists:{items:[null,{id:'p1',name:'Calm',owner:{display_name:'Ada'}}]},
    albums:{items:[{id:'a1',name:'Rain',artists:[{name:'B'},{name:'C'}]}]},
    artists:{items:[{id:'r1',name:'Piano'}]},
  }),empty(),empty())
  assert.deepEqual(await api.find('  rain & wind '),[
    {id:'p1',name:'Calm',detail:'Playlist · Ada'},
    {id:'album:a1',name:'Rain',detail:'Album · B, C'},
    {id:'artist:r1',name:'Piano',detail:'Artist'},
  ])
  assert.equal(calls[0]?.url,base+'/search?type=playlist,album,artist&limit=5&q=rain%20%26%20wind')
  await api.control('play',undefined,'album:a1')
  await api.control('play',undefined,'p1')
  assert.deepEqual(calls.slice(1).map(c=>c.options.body),
    ['{"context_uri":"spotify:album:a1"}','{"context_uri":"spotify:playlist:p1"}'])
  assert.deepEqual(await api.find('  '),[])
})

test('a share link is looked up by ID and still works when Spotify hides the playlist', async()=>{
  const {api,calls}=fixture(Response.json({name:'Calm'}),error(404),Response.json({name:'Rain'}),Response.json({}))
  assert.deepEqual(await api.find('https://open.spotify.com/playlist/p1?si=abc'),[{id:'p1',name:'Calm',detail:'Playlist'}])
  assert.deepEqual(await api.find('https://open.spotify.com/intl-de/playlist/p2'),
    [{id:'p2',name:'Playlist from link',detail:'Playlist'}])
  assert.deepEqual(await api.find('spotify:album:a1'),[{id:'album:a1',name:'Rain',detail:'Album'}])
  // A different site is an ordinary search, not a lookup.
  await api.find('https://example.com/playlist/p3')
  assert.deepEqual(calls.map(c=>c.url.slice(base.length).split('?')[0]),['/playlists/p1','/playlists/p2','/albums/a1','/search'])
})

test('concurrent requests share a refresh on 401 and get a new token on expiry', async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date()})
  const {api,calls}=fixture(error(401),error(401),empty(),empty(),empty(),empty())
  await Promise.all([api.playback(),api.control('play')])
  t.mock.timers.tick(59000)
  await api.control('pause')
  t.mock.timers.tick(1000)
  await api.playback()
  assert.deepEqual(calls.map(c=>new Headers(c.options.headers).get('Authorization')),
    [1,1,2,2,2,3].map(i=>'Bearer test-'+i))
})

test('a second 401 asks to reconnect and blocks further requests', async()=>{
  const client=fixture(error(401),error(401))
  await failure(client.api.playback(),'reconnect')
  await failure(client.api.control('play'),'reconnect')
  assert.equal(client.tokens,2)
  assert.equal(client.calls.length,2)
})

test('malformed credentials never reach fetch or a displayed error', async()=>{
  let requests=0
  const api=new SpotifyApi(async()=>({accessToken:'sensitive\r\nX-Test: value',expiresIn:60}),
    async()=>{requests++;return empty()})
  const issue=await failure(api.playback(),'reconnect')
  assert.doesNotMatch(issue.message,/sensitive/)
  assert.equal(requests,0)
})

test('Retry-After covers every route and even postpones an expired token refresh', async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date()})
  const client=fixture(new Response(null,{status:429,headers:{'Retry-After':'90'}}),empty())
  assert.equal((await failure(client.api.playback(),'rate')).retryAfter,90)
  t.mock.timers.tick(89999)
  assert.equal((await failure(client.api.control('play'),'rate')).retryAfter,1)
  assert.equal(client.tokens,1)
  assert.equal(client.calls.length,1)
  t.mock.timers.tick(1)
  await client.api.playback()
  assert.equal(client.tokens,2)
})

test('Retry-After accepts HTTP dates and uses a finite fallback for invalid headers', async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(0)})
  for(const [value,delay] of [[new Date(75000).toUTCString(),75],['not a date',60],['9'.repeat(400),60]] as const){
    const {api}=fixture(new Response(null,{status:429,headers:{'Retry-After':value}}))
    assert.equal((await failure(api.playback(),'rate')).retryAfter,delay)
  }
})

test('a rate limit during token refresh also blocks new token requests', async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date()})
  let requests=0
  const api=new SpotifyApi(async()=>{
    if(++requests===1)throw new SpotifyError('rate','Slow down.',20)
    return {accessToken:'example',expiresIn:60}
  },async()=>empty())
  await failure(api.playback(),'rate')
  t.mock.timers.tick(19000)
  await failure(api.devices(),'rate')
  assert.equal(requests,1)
  t.mock.timers.tick(1000)
  await api.playback()
  assert.equal(requests,2)
})

test('disconnect during refresh drops its result before any playback request', async()=>{
  const client=fixture()
  const request=client.api.playback()
  client.api.close()
  await failure(request,'reconnect')
  await failure(client.api.playlists(),'reconnect')
  assert.equal(client.tokens,1)
  assert.equal(client.calls.length,0)
})
