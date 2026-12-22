import {SpotifyError, type SpotifyApi, type Device, type Match, type Playback, type Playlist} from './spotify-api.ts'
import {isRecord} from './types.ts'

type Remote = Pick<SpotifyApi,'playback'|'devices'|'playlists'|'find'|'control'|'transfer'|'close'>
type Action = 'play'|'pause'|'previous'|'next'
interface Options { typing: boolean, leave: boolean, goal: boolean }
interface Hooks {
  load?(): unknown
  save(value: {options: Options, choices: Record<string,Playlist>}): void
  update(): void
  stopAmbience(polledAt?: number): void
  reconnect(): void
  notify(message: string): void
}

const interval = 15_000
const offline = 'Can’t reach Spotify. Check your connection.'
// Each tab measures performance.now() from its own time origin. Use the
// shared clock so a late reply can't stop a newer sound in another tab.
const playbackTime = () => performance.timeOrigin + performance.now()

// The writing key is "daily" or a local project ID. Only the chosen Spotify
// playlist ID crosses the network, even when playback starts on a keystroke.
export function spotifySession(saved: unknown, hooks: Hooks, restoring=false) {
  const options = {typing:false,leave:false,goal:false}
  const choices = new Map<string,Playlist>()
  let api: Remote | undefined, writing: string | undefined, day = ''
  let panel = false, visible = true, online = true, typed = false
  let pending: keyof Options | undefined
  let activeUntil = 0, nextPoll = 0, failures = 0, polling = false
  let timer: number | undefined
  let track: Playback | undefined, devices: Device[] = [], playlists: Playlist[] | undefined
  let started: string | undefined
  let controlError = '', pollError = '', listError = '', deviceError = ''
  let loading = false
  let commands = Promise.resolve(), revision = 0, controlling = false
  let ambienceRevision = 0, expired = false, confirmedStopped = false
  let ambienceReadyAt: number | undefined = 0
  const choice = () => writing ? choices.get(writing) : undefined

  function preferences(value: unknown) {
    const prefs = isRecord(value) && isRecord(value.options) ? value.options : {}
    options.typing = prefs.typing===true
    options.leave = prefs.leave===true
    options.goal = prefs.goal===true
    choices.clear()
    if (isRecord(value) && isRecord(value.choices)) {
      for (const [key,list] of Object.entries(value.choices)) {
        if (isRecord(list) && typeof list.id==='string' && list.id && typeof list.name==='string')
          choices.set(key,{id:list.id,name:list.name})
      }
    }
    if (started!==choice()?.id) started = undefined
  }
  preferences(saved)

  // Another tab may have written before its storage event reaches us.
  function changePreference(change: ()=>void) {
    if (hooks.load) preferences(hooks.load())
    change()
    hooks.save({options,choices:Object.fromEntries(choices)})
    hooks.update()
  }

  function failed(error: unknown) {
    if (error instanceof SpotifyError && error.kind==='reconnect') {
      connect(undefined,true)
      hooks.reconnect()
    }
    return error instanceof SpotifyError ? error.message : offline
  }

  function connect(remote?: Remote,needsReconnect=false) {
    api?.close()
    api = remote
    // An expired credential says nothing about audio still playing on a phone.
    expired = needsReconnect
    if (!expired) track = undefined
    confirmedStopped = false
    playlists = started = undefined
    devices = []
    controlError = pollError = listError = deviceError = ''
    nextPoll = failures = 0
    polling = controlling = loading = false
    commands = Promise.resolve()
    restoring = false
    if (remote && pending) automatic(pending)
    pending = undefined
    schedule()
    if (remote && panel) void loadLists()
    hooks.update()
  }

  function schedule() {
    clearTimeout(timer)
    timer = undefined
    if (!api || !visible || !online || polling || (!panel && Date.now()>=activeUntil)) return
    const wait = nextPoll-Date.now()
    if (wait>0) timer = setTimeout(schedule,Math.min(wait,2_147_483_647))
    else void poll(api)
  }

  async function poll(remote: Remote) {
    polling = true
    const before = revision, requestedAt = playbackTime()
    try {
      const state = await remote.playback()
      if (api!==remote) return
      // A read started before a control action can describe the old track.
      if (before===revision && !controlling) {
        track = state
        confirmedStopped = false
        // A different tab may have paused Spotify and started Rain between polls.
        if (track.playing) hooks.stopAmbience(requestedAt)
      }
      pollError = ''
      failures = 0
    } catch (error) {
      if (api!==remote) return
      pollError = failed(error)
      failures++
      if (error instanceof SpotifyError && error.retryAfter)
        nextPoll = Date.now()+error.retryAfter*1000
    } finally {
      if (api===remote) {
        polling = false
        nextPoll = Math.max(nextPoll,Date.now()+interval*2**Math.min(5,failures))
        schedule()
        hooks.update()
      }
    }
  }

  // Fetch the pickers on opening or reconnecting. Playback polls must
  // never replace an open select or repeatedly enumerate a large library.
  async function loadLists() {
    if (!api || !panel || !visible || !online || loading) return
    const remote = api
    loading = true
    deviceError = listError = ''
    hooks.update()
    try {
      const available = await remote.devices()
      if (remote===api) devices = available
    } catch (error) {
      if (remote===api) deviceError = failed(error)
    }
    if (api!==remote) return
    hooks.update()
    // An unavailable device picker needn't hide the writer's playlists.
    if (panel && visible && online) {
      try {
        const lists = await remote.playlists()
        if (remote===api) playlists = lists
      } catch (error) {
        if (remote===api) listError = failed(error)
      }
    }
    if (api===remote) {
      loading = false
      hooks.update()
    }
  }

  async function play(remote: Remote,playlist: string | undefined) {
    async function discover() {
      const available = await remote.devices()
      if (api!==remote || !online) throw new SpotifyError('offline',offline)
      devices = available
      return devices.find(device=>device.active)?.id ?? (devices.length===1 ? devices[0]?.id : undefined)
    }
    // Let Spotify follow the current player, even when paused. Never send a
    // device ID solely on the strength of an old snapshot from the picker.
    let target: string | undefined
    if (!track?.deviceId && !track?.playing && devices.length===1 && !devices[0]?.active)
      target = await discover()
    try {
      await remote.control('play',target,playlist)
    } catch (error) {
      if (api!==remote || !online || !(error instanceof SpotifyError)) throw error
      // A targeted player can disappear between discovery and Play.
      if (error.kind!=='device' && !(target && error.kind==='notFound')) throw error
      const next = await discover()
      if (!next || next===target) throw error
      target = next
      await remote.control('play',target,playlist)
    }
    return target
  }

  // Keep a pause behind any in-flight play, including on a fast exit from
  // Write. A late response from a disconnected account has no effect.
  function control(action: Action|'transfer', id?: string, ambient=false) {
    const remote = api, key = writing, selection = ambienceRevision
    if (!remote) return Promise.resolve(false)
    let success = false
    commands = commands.then(async () => {
      if (api!==remote) return
      controlling = true
      try {
        if (!online) throw new SpotifyError('offline',offline)
        if (action==='transfer' && id) {
          await remote.transfer(id)
          if (api!==remote) return
          devices = devices.map(device=>({...device,active:device.id===id}))
          if (track) track.deviceId = id
        } else if (action!=='transfer') {
          let target: string | undefined
          if (action==='play') target = await play(remote,id)
          else await remote.control(action)
          if (api!==remote) return
          if (action==='play' || action==='pause') {
            track ??= {playing:false,title:'',artist:'',cover:'',deviceId:''}
            track.playing = action==='play'
            if (target) track.deviceId = target
          }
          if (action==='play' && id && writing===key && choice()?.id===id) started = id
          if (action!=='pause' && selection===ambienceRevision) hooks.stopAmbience()
        }
        success = true
        confirmedStopped = false
        controlError = ''
      } catch (error) {
        if (api!==remote) return
        if (ambient && error instanceof SpotifyError && error.kind==='device') {
          if (track) track.playing = false
          controlError = ''
          success = true
          return
        }
        controlError = failed(error)
        if (api && !panel) hooks.notify(controlError)
      } finally {
        if (api===remote) {
          revision++
          controlling = false
          hooks.update()
        }
      }
    })
    return commands.then(()=>success)
  }

  function startPlaylist() {
    const list = choice()
    if (!list || !api) return
    typed = true
    return control('play',list.id)
  }

  // The editor can be ready before the saved connection. Only the most
  // recent requested action is still relevant when status arrives.
  function automatic(action: keyof Options) {
    if (!options[action]) return
    if (restoring) pending = action
    else if (action==='typing') void startPlaylist()
    else void control('pause')
  }

  function goalReached() {
    if (!options.goal || (!api && !restoring)) return
    typed = true
    automatic('goal')
  }

  return {
    options, connect, startPlaylist, loadLists, goalReached,
    control(action: Action|'transfer',id?: string) {
      // A manual playback choice takes precedence over start-on-typing.
      if (api && action!=='transfer') typed = true
      return control(action,id)
    },
    get connected() { return !!api },
    get restoring() { return restoring },
    get choice() { return choice() },
    get offer() { return api && choice()?.id!==started ? choice() : undefined },
    get writing() { return writing },
    get track() { return track },
    get devices() { return devices },
    get playlists() { return playlists },
    get message() { return !online ? offline : controlError || pollError || listError || deviceError },
    get retryLists() { return online && !loading && !!(listError || deviceError) },
    async find(query: string): Promise<Match[]> {
      const remote = api
      if (!remote) return []
      try { return await remote.find(query) }
      catch (error) {
        // A late failure from a replaced connection mustn't expire the new one.
        if (api!==remote) return []
        throw new Error(failed(error))
      }
    },
    sync(value: unknown) {
      preferences(value)
      hooks.update()
    },
    setOption(key: keyof Options,value: boolean) {
      changePreference(()=>{ options[key] = value })
    },
    choose(list?: Playlist) {
      const key = writing
      if (!key) return
      changePreference(()=>{
        if (list) choices.set(key,list)
        else choices.delete(key)
        started = undefined
      })
    },
    view(key?: string,date='') {
      if (writing===key && day===date) return
      if (pending==='typing') pending = undefined
      if (writing!==undefined && key===undefined) automatic('leave')
      writing = key
      day = date
      typed = false
      started = undefined
      activeUntil = 0
      schedule()
      hooks.update()
    },
    edit(inputType: string,reachedGoal: boolean) {
      if ((!api && !restoring) || !writing) return
      // Match the journal's three-minute break for polling. A pause to think
      // or a chapter switch doesn't restart the playlist in the same writing.
      activeUntil = Date.now()+180_000
      if (timer===undefined) schedule()
      if (reachedGoal && options.goal) return goalReached()
      if (!typed && /^insert(Text|CompositionText|FromComposition|ReplacementText)$/.test(inputType)) {
        typed = true
        if (choice()) automatic('typing')
      }
    },
    acceptsPoll(polledAt: number) {
      return ambienceReadyAt!==undefined && polledAt>ambienceReadyAt
    },
    beforeAmbience(confirmStopped?: ()=>boolean,switching=false) {
      if (!api && !expired && !restoring) {
        ambienceReadyAt = playbackTime()
        return
      }
      typed = true
      if (pending==='typing') pending = undefined
      // A late Play or poll must not close this new local audio context.
      const selection = ++revision
      ambienceRevision = selection
      // Polls in another tab can still see playback until our Pause completes.
      ambienceReadyAt = undefined
      // A phone may have resumed playback since the last poll. If we can't
      // pause it, reuse confirmation only for a direct switch of local sounds.
      return control('pause',undefined,true).then(paused=>{
        if (selection!==ambienceRevision) return false
        ambienceReadyAt = playbackTime()
        if (paused || (switching && confirmedStopped)) return true
        if (!confirmStopped?.()) return false
        confirmedStopped = true
        if (track) track.playing = false
        hooks.update()
        return true
      })
    },
    activity(open: boolean,shown: boolean,reachable: boolean) {
      const opening = open && shown && reachable && !(panel && visible && online)
      panel = open
      visible = shown
      if (reachable && !online) confirmedStopped = false
      online = reachable
      schedule()
      if (opening) void loadLists()
      hooks.update()
    },
  }
}
