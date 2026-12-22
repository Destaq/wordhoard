import {SpotifyApi, SpotifyError, type Match, type Playlist} from './spotify-api.ts'
import {spotifySession} from './spotify.ts'
import {differentJournal, localRequest, persistLaunchKey, SaveError} from './store.ts'
import {isRecord} from './types.ts'
import {$, btn, escape, ib, icon, modal, read, remember, tell} from './ui.ts'

const reconnect = 'Reconnect Spotify in Settings.'
const unavailable = 'Couldn’t reach Spotify. Check your connection.'
const linked = 'spotify-linked'

async function request(path: 'connect'|'disconnect'|'status'|'token', body?: object) {
  // A background token request can notice a journal switch before autosave.
  const wasDifferent = differentJournal
  const {response,data} = await localRequest('spotify/'+path,body ? 'POST' : 'GET',body).catch(error=>{
    if (!wasDifferent && differentJournal) window.dispatchEvent(new Event('differentjournal'))
    if (error instanceof SaveError) throw new SpotifyError('other',error.message)
    throw error
  })
  if (!isRecord(data)) throw new SpotifyError('other',unavailable)
  if (response.ok) return data
  if (response.status===401) throw new SpotifyError('reconnect',reconnect)
  if (response.status===429)
    throw new SpotifyError('rate','Try Spotify again later.',typeof data.retryAfter==='number' ? data.retryAfter : 60)
  throw new SpotifyError('other',typeof data.error==='string' ? data.error : unavailable)
}

async function getToken() {
  const {accessToken,expiresIn} = await request('token',{})
  if (typeof accessToken!=='string' || typeof expiresIn!=='number') throw new SpotifyError('reconnect',reconnect)
  return {accessToken,expiresIn}
}

function panelMarkup(daily: boolean) {
  return `<section id="spotify" aria-labelledby="spotify-title">
    <h3 id="spotify-title" class="tool-heading">Spotify</h3>
    <div class="spotify-player">
      <div class="spotify-track" aria-live="polite" aria-atomic="true"></div>
      <div class="spotify-buttons">
        ${ib('spotify-previous','skip-back','Previous track')}
        ${ib('spotify-toggle','play','Play Spotify')}
        ${ib('spotify-next','skip-forward','Next track')}
      </div>
    </div>
    <label hidden>Device<select id="spotify-device"></select></label>
    <label for="spotify-playlist">Music for ${daily ? 'daily pages' : 'this manuscript'}</label>
    <div class="spotify-picker">
      <select id="spotify-playlist" disabled><option>Loading playlists…</option></select>
      ${ib('spotify-start','play','Play this music','disabled')}
    </div>
    <form id="spotify-search">
      <input type="search" id="spotify-query" aria-label="Search Spotify" placeholder="Search Spotify or paste a link" autocomplete="off" spellcheck="false">
      <button class="btn">Search</button>
    </form>
    <p class="hint" id="spotify-found" role="status"></p>
    <ul id="spotify-matches"></ul>
    <p class="hint" id="spotify-message" role="status"></p>
    ${btn('spotify-retry','Reload devices and playlists','','text-btn','hidden')}
  </section>`
}

export function setupSpotify(desktop: boolean) {
  let state: 'ready'|'checking'|'pending'|'expired'|'unknown'|'disconnecting' = 'ready'
  let clientId = '', error = ''
  let checking: number | undefined, attempt = 0, searches = 0
  let stopAmbience: (()=>void) | undefined
  let showPlaying: (()=>void) | undefined
  // A hidden tab may still be playing or loading a sound, with polling off.
  function onPlayback(message: unknown) {
    if (message==='play' || (typeof message==='number' && session.acceptsPoll(message))) stopAmbience?.()
  }
  let playback: BroadcastChannel | undefined
  try {
    playback = new window.BroadcastChannel('wordhoard-spotify')
    playback.onmessage = event=>onPlayback(event.data)
  } catch {} // Fall back to storage events when channels are unavailable.
  let settings: HTMLElement | undefined
  const offer = $('#spotify-offer')
  const panel = () => modal.open ? modal.querySelector<HTMLElement>('#spotify') : null
  const saved = read(linked)
  let returning = false
  try {
    returning = sessionStorage.getItem('ink:spotify-login')==='1'
    if (returning) sessionStorage.removeItem('ink:spotify-login')
  } catch {}
  // Returning from authorization can leave the shared marker pending until
  // status confirms the login. Queue startup actions for that whole check.
  const restoreOnStartup = saved===true || saved==='pending' || returning
  let temporary: unknown
  const session = spotifySession(read('spotify'),{
    load: () => temporary ?? read('spotify'),
    save(value) {
      temporary = remember('spotify',value) ? undefined : value
      if (temporary) tell('These Spotify settings last until you close this window.')
    },
    stopAmbience(polledAt) {
      stopAmbience?.()
      if (playback) playback.postMessage(polledAt ?? 'play')
      else remember('spotify-playing',polledAt ?? crypto.randomUUID())
    },
    update,
    notify: tell,
    reconnect() {
      state = 'expired'
      error = reconnect
      remember(linked,'expired')
      renderSettings()
      update()
      if (!panel()) tell(reconnect)
    },
  },restoreOnStartup)

  function activity() {
    session.activity(!!panel(),!document.hidden,navigator.onLine!==false)
  }

  function update() {
    showPlaying?.()
    const name = session.offer?.name ?? ''
    if (offer.dataset.name!==name) {
      offer.dataset.name = name
      offer.innerHTML = name ? `<button type="button" class="text-btn" data-action="spotify-start"
        title="${escape('Play '+name)}">${icon('play')}<span>Play ${escape(name)}</span></button>` : ''
    }
    const section = panel()
    if (!section) return
    if (!session.connected) {
      section.innerHTML = state==='unknown' ? btn('settings','Check Spotify in Settings','','text-btn') :
        state==='expired' ? btn('settings','Reconnect Spotify in Settings','','text-btn') : ''
      return
    }
    if (!section.querySelector('#spotify-device')) return
    const track = session.track
    const now = $('.spotify-track',section)
    const info = JSON.stringify([track?.title,track?.artist,track?.cover])
    if (now.dataset.track!==info) {
      now.dataset.track = info
      const cover = track?.cover ? `<img width="44" height="44" referrerpolicy="no-referrer" src="${escape(track.cover)}" alt="">` : ''
      now.innerHTML = cover+`<div><strong>${escape(track?.title || 'Nothing playing')}</strong><small>${escape(track?.artist)}</small></div>`
    }
    const play = $('[data-action="spotify-toggle"]',section)
    play.title = track?.playing ? 'Pause Spotify' : 'Play Spotify'
    play.setAttribute('aria-label',play.title)
    play.innerHTML = icon(track?.playing ? 'pause' : 'play')
    const device = $<HTMLSelectElement>('#spotify-device',section)
    const label = device.parentElement
    // The current player may be restricted and absent from the picker.
    const active = session.devices.find(item=>track?.deviceId ? item.id===track.deviceId : item.active)
    if (label) label.hidden = !session.devices.length || (session.devices.length===1 && !!active)
    selectOptions(device,session.devices,active?.id,'Choose a device')
    const picker = $<HTMLSelectElement>('#spotify-playlist',section)
    if (session.playlists) {
      const lists = session.playlists, choice = session.choice
      const missing = choice && !lists.some(item=>item.id===choice.id)
      selectOptions(picker,missing ? [choice,...lists] : lists,choice?.id,
        lists.length || choice ? 'None' : 'No playlists yet')
      picker.disabled = !lists.length && !choice
    } else picker.innerHTML = session.retryLists ? '<option>Playlists unavailable</option>' : '<option>Loading playlists…</option>'
    $<HTMLButtonElement>('[data-action="spotify-start"]',section).disabled = !session.choice
    $('[data-action="spotify-retry"]',section).hidden = !session.retryLists
    const status = $('#spotify-message',section)
    if (status.textContent!==session.message) status.textContent = session.message
  }

  function selectOptions(select: HTMLSelectElement,items: Playlist[],id: string | undefined,placeholder: string) {
    const content = `<option value="">${placeholder}</option>`+
      items.map(item=>`<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('')
    if (select.dataset.content!==content) {
      select.dataset.content = content
      select.innerHTML = content
    }
    select.value = id || ''
  }

  function renderSettings(openSetup=false) {
    if (!settings?.isConnected) return
    if (state==='checking' || state==='disconnecting') {
      const message = state==='checking' ? 'Checking Spotify connection…' : 'Disconnecting Spotify…'
      settings.innerHTML = `<h2>Spotify</h2><p role="status">${message}</p>`
      return
    }
    if (state==='unknown') {
      settings.innerHTML = `<h2>Spotify</h2><p role="status">${escape(error)}</p>
        <div class="actions">${btn('spotify-status','Retry')}${btn('spotify-disconnect','Disconnect')}</div>`
      return
    }
    const pending = state==='pending', expired = state==='expired'
    const port = desktop ? '43821' : location.port
    const redirect = 'http://127.0.0.1'+(port ? ':'+port : '')+'/spotify/callback'
    const toggle = (key: keyof typeof session.options,label: string) =>
      `<label class="pref"><span>${label}</span><input type="checkbox" data-spotify="${key}" ${session.options[key] ? 'checked' : ''}></label>`
    const uri = `<div class="spotify-uri"><code>${escape(redirect)}</code>
      <button type="button" class="btn" id="spotify-copy" aria-label="Copy redirect URI">Copy</button></div>`
    const dashboard = '<a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">Spotify Developer Dashboard</a>'
    const guide = '<small><a href="https://developer.spotify.com/documentation/web-api/concepts/apps" target="_blank" rel="noopener noreferrer">Spotify’s guide</a></small>'
    settings.innerHTML = `<h2>Spotify</h2>
      ${pending ? '<p>Finish signing in with Spotify in your browser.</p>' : session.connected ?
        `<p>Keep Spotify open on your device. In Write, open Ambient sounds to choose your music.</p>
        ${toggle('typing','Play my music when I start typing')}
        ${toggle('leave','Pause when I leave Write')}
        ${toggle('goal','Pause when I reach my daily goal')}
        <details><summary>Connection details</summary><p>Redirect URI for the ${dashboard}</p>${uri}${guide}</details>` :
        `<details ${openSetup || expired || error ? 'open' : ''}><summary>Set up Spotify</summary>
          <ol>
            <li>Open the <strong>${dashboard}</strong> and choose <strong>Create app</strong>. Give the app a name.</li>
            <li>Select <strong>Web API</strong>. Copy this redirect URI into the app settings.${uri}</li>
            <li>Save the app. Paste its <strong>Client ID</strong> below.</li>
          </ol>
          ${guide}
          <form id="spotify-connect"><label for="spotify-client">Client ID</label>
            <input id="spotify-client" required pattern="[0-9a-fA-F]{32}" title="Paste the 32-character Client ID"
              value="${escape(clientId)}" spellcheck="false" autocomplete="off" autocapitalize="none">
            <div class="actions"><button class="btn primary" aria-describedby="spotify-premium">${expired ? 'Reconnect' : 'Connect'}</button>
              <small id="spotify-premium">Playback controls need Spotify Premium.</small></div>
          </form></details>`}
      <p role="status">${escape(error)}</p>
      ${pending || session.connected || expired ? btn('spotify-disconnect',pending ? 'Cancel sign-in' : 'Disconnect','','btn') : ''}`
    const copy = settings.querySelector<HTMLButtonElement>('#spotify-copy')
    const code = settings.querySelector('.spotify-uri code')
    if (copy && code) copy.onclick = () => {
      try {
        // Use the normal copy event so pasting the URI back earns no credit.
        copy.focus({preventScroll:true})
        const selection = document.getSelection()
        selection?.selectAllChildren(code)
        if (selection?.toString()!==redirect || !document.execCommand('copy')) throw Error()
        selection.removeAllRanges()
        tell('Redirect URI copied.')
      } catch { tell('Select the redirect URI and copy it.') }
    }
    if (desktop) for (const link of settings.querySelectorAll<HTMLAnchorElement>('a')) {
      link.onclick = async event => {
        event.preventDefault()
        const bridge = window.webkit?.messageHandlers?.wordhoard
        const opened = await bridge?.postMessage({action:'spotifyLink',url:link.href}).catch(()=>false)
        if (!opened) tell('Couldn’t open the link.')
      }
    }
    const form = settings.querySelector<HTMLFormElement>('#spotify-connect')
    if (form) {
      const input = $<HTMLInputElement>('#spotify-client',form)
      input.oninput = () => { clientId = input.value = input.value.trim() }
      form.onsubmit = event => {
        event.preventDefault()
        clientId = input.value
        $('button',form).setAttribute('disabled','')
        void authorize()
      }
      // A different browser or a cleared preference store may still have a
      // saved connection. Check locally when the writer opens setup.
      const details = $<HTMLDetailsElement>('details',settings)
      if (!details.open) details.ontoggle = () => { if (details.isConnected && details.open) void check(true) }
    }
    settings.onchange = event => {
      if (!(event.target instanceof HTMLInputElement)) return
      const key = event.target.dataset.spotify
      if (key==='typing' || key==='leave' || key==='goal') session.setOption(key,event.target.checked)
    }
  }

  function unknownConnection(reason: unknown, message: string) {
    // Stop playback requests, but keep the saved marker until confirmed.
    state = 'unknown'
    error = reason instanceof SpotifyError && reason.kind==='other' && reason.message!==unavailable ?
      reason.message : message
    session.connect(undefined,true)
    renderSettings()
  }

  async function authorize() {
    const current = ++attempt
    function checkSession() {
      if (!desktop && !persistLaunchKey()) throw new SpotifyError('other','Allow session storage to connect Spotify.')
    }
    try {
      if (navigator.onLine===false) throw new SpotifyError('offline',unavailable)
      checkSession()
      const result = await request('connect',{clientId})
      if (current!==attempt) return
      error = ''
      if (!desktop && typeof result.url==='string' && result.url.startsWith('https://accounts.spotify.com/authorize?')) {
        if (!settings?.isConnected) return
        // The callback returns to this tab and origin with a clean URL.
        // Only a confirmed connection should activate other open tabs.
        checkSession()
        remember(linked,'pending')
        try { sessionStorage.setItem('ink:spotify-login','1') } catch {}
        location.assign(result.url)
      } else if (desktop && result.pending===true) {
        state = 'pending'
        remember(linked,'pending')
        renderSettings()
        void check()
      } else throw new SpotifyError('other','Couldn’t start Spotify sign-in.')
    } catch (reason) {
      if (current!==attempt) return
      error = reason instanceof SpotifyError ? reason.message : unavailable
      renderSettings()
    }
  }

  async function check(openSetup=false) {
    const current = ++attempt
    clearTimeout(checking)
    const wasPending = state==='pending'
    if (!wasPending) { state = 'checking'; renderSettings() }
    try {
      const result = await request('status')
      if (current!==attempt) return
      if (typeof result.connected!=='boolean' || typeof result.pending!=='boolean') throw new Error()
      if (result.pending===true) {
        if (!wasPending) { state = 'pending'; renderSettings() }
        checking = setTimeout(()=>void check(),1500)
        return
      }
      state = 'ready'
      error = typeof result.error==='string' ? result.error : ''
      if (typeof result.clientId==='string') clientId = result.clientId
      if (result.connected===true && !error) {
        remember(linked,true)
        session.connect(new SpotifyApi(getToken))
        if (returning || wasPending) tell('Spotify connected. Choose your music in Ambient sounds.',5000)
        if (modal.open && modal.querySelector('.tool-tracks')) {
          panel()?.remove()
          openPanel()
        }
      } else {
        if (wasPending && !error) error = 'Sign-in ended. Try again.'
        if (result.connected) state = 'expired'
        remember(linked,result.connected ? 'expired' : false)
        session.connect(undefined,result.connected)
      }
      returning = false
      renderSettings(openSetup)
    } catch (reason) {
      if (current!==attempt) return
      unknownConnection(reason,'Couldn’t check the Spotify connection.')
    }
  }

  async function disconnect() {
    const current = ++attempt
    clearTimeout(checking)
    state = 'disconnecting'
    renderSettings()
    session.connect()
    try {
      const result = await request('disconnect',{})
      if (current!==attempt) return
      if (result.connected!==false) throw new Error()
      remember(linked,false)
      state = 'ready'
      clientId = error = ''
      renderSettings()
    } catch (reason) {
      if (current!==attempt) return
      unknownConnection(reason,'Couldn’t disconnect Spotify. Try again.')
    }
  }

  function choose(match: Match) {
    session.choose({id:match.id,name:match.name})
    $('#spotify-matches',modal).innerHTML = ''
    $('#spotify-found',modal).textContent = match.name+' selected.'
    $<HTMLInputElement>('#spotify-query',modal).value = ''
    $<HTMLButtonElement>('[data-action="spotify-start"]',modal).focus()
  }

  async function search(form: HTMLFormElement) {
    const query = $<HTMLInputElement>('#spotify-query',form).value.trim()
    if (!query) return
    const box = $('#spotify-matches',modal), found = $('#spotify-found',modal), current = ++searches
    box.innerHTML = ''
    found.textContent = 'Searching…'
    try {
      const matches = await session.find(query)
      if (current!==searches || !box.isConnected) return
      const [first] = matches
      // A pasted link already names exactly what to play.
      if (first && matches.length===1 && /^(https?:|spotify:)/i.test(query)) return choose(first)
      found.textContent = first ? matches.length+(matches.length===1 ? ' result' : ' results') : 'No results.'
      box.innerHTML = matches.map((match,i)=>`<li><button type="button" data-match="${i}">
        <span>${escape(match.name)}</span><small>${escape(match.detail)}</small></button></li>`).join('')
      for (const button of box.querySelectorAll<HTMLButtonElement>('[data-match]')) {
        const match = matches[Number(button.dataset.match)]
        if (match) button.onclick = () => choose(match)
      }
    } catch (reason) {
      if (current===searches && box.isConnected) found.textContent = reason instanceof Error ? reason.message : unavailable
    }
  }

  function openPanel() {
    if (!session.connected && state!=='expired' && state!=='unknown') return
    $('.modal-body',modal).insertAdjacentHTML('afterbegin',panelMarkup(session.writing==='daily'))
    const device = $<HTMLSelectElement>('#spotify-device',modal)
    device.onchange = () => { if (device.value) void session.control('transfer',device.value) }
    const lists = $<HTMLSelectElement>('#spotify-playlist',modal)
    lists.onchange = () => {
      const current = session.choice
      session.choose(current?.id===lists.value ? current : session.playlists?.find(item=>item.id===lists.value))
    }
    const form = $<HTMLFormElement>('#spotify-search',modal)
    form.onsubmit = event => { event.preventDefault(); void search(form) }
    activity()
  }

  if (restoreOnStartup) void check()
  else if (saved==='expired') { state = 'expired'; error = reconnect; session.connect(undefined,true) }
  document.addEventListener('visibilitychange',activity)
  window.addEventListener('online',activity)
  window.addEventListener('offline',activity)
  modal.addEventListener('close',activity)
  window.addEventListener('storage',event=>{
    if (event.key==='ink:spotify-playing') {
      const message = read('spotify-playing')
      return onPlayback(typeof message==='string' ? 'play' : message)
    }
    if (event.key==='ink:spotify') {
      temporary = undefined
      session.sync(read('spotify'))
      if (settings?.isConnected) {
        for (const input of settings.querySelectorAll<HTMLInputElement>('[data-spotify]')) {
          const key = input.dataset.spotify
          if (key==='typing' || key==='leave' || key==='goal') input.checked = session.options[key]
        }
      }
      return
    }
    if (event.key!=='ink:'+linked) return
    const marker = read(linked)
    if (marker===true) void check()
    else if (marker===false || marker==='expired') {
      attempt++
      clearTimeout(checking)
      state = marker==='expired' ? 'expired' : 'ready'
      error = marker==='expired' ? reconnect : ''
      session.connect(undefined,marker==='expired')
      renderSettings()
    }
  })
  activity()

  return {
    view:session.view, edit:session.edit, goalReached:session.goalReached, beforeAmbience:session.beforeAmbience,
    bindAmbience(stop: ()=>void,changed: ()=>void) { stopAmbience = stop; showPlaying = changed },
    get playing() { return session.connected && session.track?.playing ? session.track.title || 'Spotify' : '' },
    settings(section: HTMLElement) { settings = section; renderSettings() },
    openPanel,
    command(action: string) {
      switch (action) {
        case 'spotify-disconnect': return disconnect()
        case 'spotify-status': return check(true)
        case 'spotify-retry': return session.loadLists()
        case 'spotify-start': return session.startPlaylist()
        case 'spotify-toggle': return session.control(session.track?.playing ? 'pause' : 'play')
        case 'spotify-next': return session.control('next')
        case 'spotify-previous': return session.control('previous')
      }
    },
  }
}
