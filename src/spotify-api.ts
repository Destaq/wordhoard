import {isList,isRecord} from './types.ts'

export interface Playback { playing: boolean, title: string, artist: string, cover: string, deviceId: string }
export interface Device { id: string, name: string, active: boolean }
// Saved choices from version 1.0 hold a bare playlist ID. Albums and artists
// add their kind, for example "album:4aawyAB9vmqN3uQ7FjRGTy".
export interface Playlist { id: string, name: string }
export interface Match extends Playlist { detail: string }
type Kind = 'playlist' | 'album' | 'artist'
type Access = {accessToken: string, expiresIn: number}
type Cached = {value: string, until: number}
type Failure = 'reconnect' | 'premium' | 'device' | 'notFound' | 'offline' | 'rate' | 'other'

export class SpotifyError extends Error {
  readonly kind: Failure
  readonly retryAfter: number
  constructor(kind: Failure, message: string, retryAfter=0) {
    super(message)
    this.kind=kind
    this.retryAfter=retryAfter
  }
}

const reconnect=()=>new SpotifyError('reconnect','Reconnect Spotify in Settings.')
const failed=()=>new SpotifyError('other','The Spotify request failed. Try again.')
const limited=(seconds: number)=>new SpotifyError('rate','Spotify is busy. Try again later.',seconds)
const text=(s: unknown)=>typeof s==='string'?s:''
const contextId=(kind: Kind,id: string)=>kind==='playlist'?id:kind+':'+id
const contextUri=(id: string)=>'spotify:'+(id.includes(':')?id:'playlist:'+id)
const names=(items: unknown)=>isList(items)?items.filter(isRecord).map(a=>text(a.name)).filter(Boolean).join(', '):''
const label={playlist:'Playlist',album:'Album',artist:'Artist'}

function linked(query: string): {kind: Kind, id: string} | undefined {
  const match=/^(?:https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?|spotify:)(playlist|album|artist)[/:]([A-Za-z0-9]+)(?:[/?#].*)?$/i.exec(query)
  const kind=match?.[1]?.toLowerCase(), id=match?.[2]
  return id && (kind==='playlist' || kind==='album' || kind==='artist')?{kind,id}:undefined
}

function retryDelay(header: string | null) {
  if(!header)return 60
  if(/^\d+$/.test(header))return Number(header)
  // HTTP also permits an absolute date. Date.parse alone accepts stray
  // numbers and partial dates, which can accidentally defer playback for years.
  const date=new Date(header)
  return date.toUTCString()===header?Math.ceil((date.getTime()-Date.now())/1000):60
}

function cover(images: unknown) {
  // Spotify orders images largest first. Only load a thumbnail from its CDN.
  if(isList(images))for(const image of images.toReversed()){
    if(isRecord(image) && typeof image.url==='string' && /^https:\/\/i\.scdn\.co\//.test(image.url))return image.url
  }
  return ''
}

async function result(response: Response,read: boolean) {
  if(response.status===429)throw limited(retryDelay(response.headers.get('Retry-After')))
  if(response.ok && (response.status===204 || !read))return null
  const data: unknown=await response.json().catch(()=>null)
  if(response.ok && isRecord(data))return data
  const reason=isRecord(data) && isRecord(data.error) && data.error.reason
  if(response.status===403 && reason==='PREMIUM_REQUIRED')
    throw new SpotifyError('premium','Playback controls need Spotify Premium.')
  // A generic 404 can suggest the same remedy, but only NO_ACTIVE_DEVICE
  // confirms it's safe to start ambient sounds after a failed pause.
  if(reason==='NO_ACTIVE_DEVICE' || (response.status===404 && !read))
    throw new SpotifyError(reason==='NO_ACTIVE_DEVICE'?'device':'notFound','Open Spotify on a device, then try again')
  if(response.status>=500)throw new SpotifyError('offline','Spotify isn’t responding. Try again.')
  throw failed()
}

// An instance belongs to one connection. Its short-lived bearer stays in
// memory. The local service keeps the refresh token and exchanges it for us.
export class SpotifyApi {
  private readonly getToken: ()=>Promise<Access>
  private readonly send: typeof fetch
  private readonly requests=new Set<AbortController>()
  private closed=false
  private cached?: Cached
  private refreshing?: Promise<Cached>
  private retryAt=0
  private readonly pauses: number[]

  constructor(getToken: ()=>Promise<Access>, send=fetch.bind(globalThis), pauses=[600,1800]) {
    this.getToken=getToken
    this.pauses=pauses
    this.send=send
  }

  close() {
    this.closed=true
    this.cached=undefined
    for(const request of this.requests)request.abort()
  }

  private check() {
    if(this.closed)throw reconnect()
    const remaining=Math.ceil((this.retryAt-Date.now())/1000)
    if(remaining>0)throw limited(remaining)
  }

  private async token() {
    if(this.cached && this.cached.until>Date.now())return this.cached
    // Polls and button presses can arrive together, even during refresh.
    this.refreshing??=this.getToken().then(({accessToken,expiresIn})=>{
      // Validate the bearer before any header constructor sees its value.
      if(this.closed || typeof accessToken!=='string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(accessToken) ||
         !Number.isSafeInteger(expiresIn) || expiresIn<=0)throw reconnect()
      this.cached={value:accessToken,until:Date.now()+expiresIn*1000}
      return this.cached
    }).finally(()=>{this.refreshing=undefined})
    return this.refreshing
  }

  // The first request after sign-in or sleep can fail before the connection
  // settles. Reads are safe to repeat. A repeated Next would skip two tracks.
  private async request(path: string,method='GET',body?: object) {
    for(let attempt=0; ;attempt++){
      try{return await this.attempt(path,method,body)}
      catch(error){
        const wait=this.pauses[attempt]
        if(method!=='GET' || this.closed || wait===undefined || !(error instanceof SpotifyError) || error.kind!=='offline')throw error
        await new Promise(resolve=>setTimeout(resolve,wait))
      }
    }
  }

  private async attempt(path: string,method: string,body?: object) {
    for(let attempt=0; ;attempt++){
      this.check()
      const controller=new AbortController()
      this.requests.add(controller)
      let timer: number | undefined
      try{
        const token=await this.token()
        this.check()
        timer=setTimeout(()=>controller.abort(),15000)
        const headers=new Headers({Authorization:'Bearer '+token.value})
        if(body)headers.set('Content-Type','application/json')
        const response=await this.send('https://api.spotify.com/v1'+path,{
          method,headers,body:body?JSON.stringify(body):undefined,signal:controller.signal,
          credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
        })
        if(response.status!==401)return await result(response,method==='GET')
        // Another request may already have replaced this exact token.
        if(this.cached===token)this.cached=undefined
        if(attempt>0)throw reconnect()
      }catch(error){
        if(!(error instanceof SpotifyError))throw new SpotifyError('offline','Can’t reach Spotify. Check your connection.')
        if(error.kind==='reconnect')this.close()
        if(error.kind==='rate'){
          const now=Date.now(), delay=error.retryAfter*1000
          this.retryAt=Math.max(this.retryAt,now+(Number.isSafeInteger(delay) && delay>0?delay:60000))
          throw limited(Math.ceil((this.retryAt-now)/1000))
        }
        throw error
      }finally{
        this.requests.delete(controller)
        clearTimeout(timer)
      }
    }
  }

  async playback(): Promise<Playback> {
    const data=await this.request('/me/player')
    if(data===null)return {playing:false,title:'',artist:'',cover:'',deviceId:''}
    if(typeof data.is_playing!=='boolean')throw failed()
    const item=isRecord(data.item)?data.item:{}
    const artist=names(item.artists) || (isRecord(item.show)?text(item.show.name):'')
    return {
      playing:data.is_playing,title:text(item.name),artist,
      cover:cover(isRecord(item.album)?item.album.images:item.images),
      deviceId:isRecord(data.device)?text(data.device.id):'',
    }
  }

  async devices(): Promise<Device[]> {
    const data=await this.request('/me/player/devices')
    if(!isList(data?.devices))throw failed()
    const devices: Device[]=[]
    for(const item of data.devices){
      if(isRecord(item) && !item.is_restricted && typeof item.id==='string' && item.id && typeof item.name==='string')
        devices.push({id:item.id,name:item.name,active:item.is_active===true})
    }
    return devices
  }

  async playlists(): Promise<Playlist[]> {
    const playlists: Playlist[]=[]
    // This includes playlists the writer follows. Count every item for
    // pagination, even the empty ones. Never follow a returned URL.
    for(let offset=0;offset<=100000;){
      const page=await this.request('/me/playlists?limit=50&offset='+offset)
      if(!isList(page?.items))throw failed()
      for(const item of page.items){
        if(isRecord(item) && typeof item.id==='string' && item.id && typeof item.name==='string')
          playlists.push({id:item.id,name:item.name})
      }
      if(!page.next || !page.items.length)break
      offset+=page.items.length
    }
    return playlists
  }

  // Search Spotify, or look up a pasted share link.
  async find(query: string): Promise<Match[]> {
    query=query.trim()
    if(!query)return []
    const link=linked(query)
    if(link){
      const {kind,id}=link
      let name=''
      try{name=text((await this.request('/'+kind+'s/'+id))?.name)}
      catch(error){
        // Spotify hides Discover Weekly and its other own playlists from
        // small apps, but the link may still play.
        if(!(error instanceof SpotifyError) || error.kind!=='other')throw error
      }
      return [{id:contextId(kind,id),name:name || label[kind]+' from link',detail:label[kind]}]
    }
    const data=await this.request('/search?type=playlist,album,artist&limit=5&q='+encodeURIComponent(query))
    const matches: Match[]=[]
    for(const kind of ['playlist','album','artist'] as const){
      const page=data?.[kind+'s']
      if(!isRecord(page) || !isList(page.items))continue
      for(const item of page.items){
        if(!isRecord(item) || typeof item.id!=='string' || !item.id || typeof item.name!=='string')continue
        const by=kind==='album'?names(item.artists):isRecord(item.owner)?text(item.owner.display_name):''
        matches.push({id:contextId(kind,item.id),name:item.name,detail:label[kind]+(by?' · '+by:'')})
      }
    }
    return matches
  }

  async control(action: 'play'|'pause'|'next'|'previous',deviceId?: string,playlistId?: string) {
    const target=deviceId?'?device_id='+encodeURIComponent(deviceId):''
    const method=action==='play' || action==='pause'?'PUT':'POST'
    const body=action==='play' && playlistId?{context_uri:contextUri(playlistId)}:undefined
    await this.request('/me/player/'+action+target,method,body)
  }

  async transfer(deviceId: string) {
    // Leaving play unset preserves the current playing or paused state.
    await this.request('/me/player','PUT',{device_ids:[deviceId]})
  }
}
