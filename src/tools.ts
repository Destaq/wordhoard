import { isRecord, isList } from './types.ts'
import { $, btn, dismiss, escape, ib, icon, modal, popup, read, recovery, remember, showRecovery, tell } from './ui.ts'
import { iso, plural, writingToday } from './journal.ts'
import { entries } from './store.ts'
import { device, host } from './host.ts'
import { CATEGORIES, PROMPTS, createPromptDeck, type PromptFilter } from './prompts.ts'
import { EPIGRAPHS, type Epigraph } from './flow/epigraphs.ts'
import { createBrownNoise } from './flow/ambient-sounds.ts'
import { createPlaylist, createRecording, type Player } from './ambience.ts'

interface ToolOptions {
  getTotal(day: string): number
  setPrompt(text: string): void
}

type Mode = 'prompt' | 'quote' | 'mine'
interface PromptSeries { start: number, lines: string[] }

const deckKey = 'wordhoard:prompt-deck'
const filters: PromptFilter[] = ['All', ...CATEGORIES]
// A failed removal has an empty draft. Only Save or Cancel clears it.
let pendingList: string | undefined
export const promptsPending = () => pendingList !== undefined

function warmups(setPrompt: ToolOptions['setPrompt']) {
  let mode: Mode = 'prompt'
  let deck: ReturnType<typeof createPromptDeck> | undefined
  let savedDeck: string | null = null
  const savedFilter = read('warmup-category')
  let filter = filters.find(category => category === savedFilter) ?? 'All'
  let series: PromptSeries, current: string | Epigraph = '', index = 0
  // ISO dates represent local calendar days. Dividing their UTC encodings avoids DST drift.
  const day = () => Date.parse(iso()) / 86400000
  const wrap = (n: number) => ((n % series.lines.length) + series.lines.length) % series.lines.length
  const today = () => wrap(day() - series.start)

  window.addEventListener('beforeunload', event => {
    if (!promptsPending()) return
    event.preventDefault()
    event.returnValue = true
  })
  modal.addEventListener('close', () => {
    if (promptsPending() && modal.querySelector('#tool-prompt-list'))
      tell('Open Writing warm-up to save or cancel your prompt changes.', 6000)
  })

  function nextPrompt() {
    // Read, draw and save synchronously in one tab. Two tabs drawing at the
    // same time can occasionally repeat a prompt, which is fine for Wordhoard.
    let raw = savedDeck
    try { raw = localStorage.getItem(deckKey) } catch {}
    if (!deck || raw !== savedDeck) {
      let saved: unknown
      try { saved = JSON.parse(raw ?? 'null') } catch {}
      deck = createPromptDeck(PROMPTS, saved)
      savedDeck = raw
    }
    const prompt = deck.draw(filter)
    if (!prompt) return
    const updated = JSON.stringify(deck.state())
    try {
      localStorage.setItem(deckKey, updated)
      savedDeck = updated
    } catch {
      // Keep drawing from memory while storage is full or unavailable.
    }
    return prompt
  }

  function draw(position = 0) {
    let caption = ''
    if (mode === 'mine') {
      index = wrap(position)
      const line = series.lines[index]
      if (!line) return
      current = line
      const count = (index + 1) + ' of ' + series.lines.length
      $('#tool-prompt-position').textContent = (index === today() ? 'Today · ' : '') + count
      $('[data-action="tool-resetDay"]').hidden = index === today()
    } else if (mode === 'quote') {
      const choices = EPIGRAPHS.filter(item => item !== current)
      const choice = choices[Math.floor(Math.random() * choices.length)]
      if (!choice) return
      current = choice
    } else {
      const prompt = nextPrompt()
      if (!prompt) return
      current = prompt.text
      caption = '<figcaption>' + prompt.category + '</figcaption>'
      for (const button of modal.querySelectorAll<HTMLButtonElement>('[data-category]')) {
        button.setAttribute('aria-pressed', String(button.dataset.category === filter))
      }
    }
    $('#tool-reading').innerHTML = typeof current !== 'string'
      ? '<blockquote>“' + escape(current.text) + '”</blockquote><figcaption>' + escape(current.author + ', ' + current.work) + '</figcaption>'
      : '<p>' + escape(current) + '</p>' + caption
    $('#tool-pin').textContent = mode === 'quote' ? 'Pin epigraph' : 'Pin prompt'
  }

  function editList() {
    $('#tool-readout').hidden = true
    $('#tool-prompt-editor').hidden = false
    const input = $<HTMLTextAreaElement>('#tool-prompt-list')
    input.value = pendingList ?? series.lines.join('\n')
    const update = () => {
      if (promptsPending()) pendingList = input.value
      const save = $<HTMLButtonElement>('[data-action="tool-saveList"]')
      save.textContent = !input.value.trim() && series.lines.length ? 'Remove list' : 'Save prompts'
      save.disabled = !input.value.trim() && !series.lines.length
    }
    input.oninput = update
    update()
    input.focus()
  }

  function select(type: Mode) {
    mode = type
    const custom = mode === 'mine'
    for (const button of modal.querySelectorAll<HTMLButtonElement>('[data-reading]')) {
      button.setAttribute('aria-pressed', String(button.dataset.reading === mode))
    }
    if (custom && (promptsPending() || !series.lines.length)) return editList()
    remember('warmup-mode', mode)
    $('#tool-prompt-editor').hidden = true
    $('#tool-readout').hidden = false
    $('.tool-categories').hidden = mode !== 'prompt'
    $('.tool-list-controls').hidden = !custom
    $('#tool-shuffle-label').textContent = mode === 'prompt' ? 'Another' : 'Shuffle'
    const single = series.lines.length < 2
    $('[data-action="tool-previous"]').hidden = single
    $('[data-action="tool-next"]').hidden = single
    $('[data-action="tool-shuffle"]').hidden = custom && single
    draw(custom ? today() : 0)
  }

  return {
    warmup() {
      const list = read('daily-prompts')
      series = isRecord(list) && typeof list.start === 'number' && Number.isSafeInteger(list.start) &&
        isList(list.lines) && list.lines.every((line): line is string => typeof line === 'string' && !!line.trim())
        ? { start: list.start, lines: list.lines } : { start: day(), lines: [] }
      popup('Writing warm-up', `
        <div class="tool-choices tool-modes" role="group" aria-label="Warm-up type">
          ${btn('tool-reading', 'Prompts', '', 'btn', 'data-reading="prompt"')}
          ${btn('tool-reading', 'Epigraphs', '', 'btn', 'data-reading="quote"')}
          ${btn('tool-reading', 'My prompts', '', 'btn', 'data-reading="mine"')}
        </div>
        <div id="tool-readout">
          <div class="tool-categories" role="group" aria-label="Prompt category">
            ${filters.map(category => btn('tool-category', category, '', 'tool-chip', 'data-category="' + category + '"')).join('')}
          </div>
          <div class="tool-list-controls">
            ${ib('tool-previous', 'chevron-left', 'Previous prompt')}
            <span id="tool-prompt-position" aria-live="polite"></span>
            ${ib('tool-next', 'chevron-right', 'Next prompt')}
            ${btn('tool-resetDay', 'Today', '', 'text-btn')}
            ${btn('tool-editList', 'Edit list', '', 'text-btn')}
          </div>
          <figure id="tool-reading" aria-live="polite" aria-atomic="true"></figure>
          <div class="tool-actions">
            <button type="button" class="btn" data-action="tool-shuffle">${icon('shuffle')}<span id="tool-shuffle-label"></span></button>
            <button type="button" class="btn primary" data-action="tool-pin">${icon('bookmark')}<span id="tool-pin">Pin prompt</span></button>
          </div>
        </div>
        <div id="tool-prompt-editor" hidden>
          <label for="tool-prompt-list">Paste one prompt per line</label>
          <textarea id="tool-prompt-list" rows="6" aria-describedby="tool-prompt-help" dir="auto"></textarea>
          <p id="tool-prompt-help">Starting today, you’ll see one prompt a day. The list repeats and stays ${host.platform === 'ios' ? 'on ' + device() : 'in this browser'}.</p>
          <div class="tool-actions">
            ${btn('tool-cancelList', 'Cancel')}
            ${btn('tool-saveList', 'Save prompts', '', 'btn primary')}
          </div>
        </div>`)
      const saved = read('warmup-mode', 'prompt')
      if (promptsPending()) return select('mine')
      select(saved === 'quote' || (saved === 'mine' && series.lines.length) ? saved : 'prompt')
    },
    reading(button: HTMLButtonElement) {
      const type = button.dataset.reading
      if (type !== mode && (type === 'prompt' || type === 'quote' || type === 'mine')) select(type)
    },
    category(button: HTMLButtonElement) {
      const next = filters.find(category => category === button.dataset.category)
      if (!next || next === filter) return
      filter = next
      remember('warmup-category', filter)
      draw()
    },
    editList,
    cancelList() {
      pendingList = undefined
      select(series.lines.length ? 'mine' : 'prompt')
      $('[data-reading="' + mode + '"]').focus()
    },
    saveList() {
      const text = $<HTMLTextAreaElement>('#tool-prompt-list').value
      const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const next = { start: day(), lines }
      if (!remember('daily-prompts', next)) {
        pendingList = text
        showRecovery(recovery('Couldn’t save your prompts','Wordhoard couldn’t keep this list on your device.',
          'tool-saveList','Check how much space is left and try again.',btn('edit-change','Return to prompts','','text-btn')))
        return
      }
      pendingList = undefined
      $('#change-status').textContent = ''
      series = next
      select(lines.length ? 'mine' : 'prompt')
      $('[data-reading="' + mode + '"]').focus()
    },
    previous: () => draw(index - 1),
    next: () => draw(index + 1),
    resetDay: () => draw(today()),
    shuffle() {
      if (mode !== 'mine') return draw()
      draw(index + 1 + Math.floor(Math.random() * (series.lines.length - 1)))
    },
    pin() {
      setPrompt(typeof current !== 'string' ? '“' + current.text + '” — ' + current.author + ', ' + current.work : current)
      dismiss()
    },
  }
}

function clock(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

interface Sprint {
  minutes: number
  left: number
  end: number
  words: number
  base: number
  day: string
}

let running: () => boolean = () => false
/** A sprint is counting words, so nothing else may change the total. */
export const sprinting = () => running()
let rest: (on: boolean) => boolean = () => false
/** Pause a running sprint, or go on with the one this paused. */
export const restSprint = (on: boolean) => rest(on)

function sprints(getTotal: ToolOptions['getTotal']) {
  const presets = [5, 15, 25, 45]
  const validMinutes = (n: number) => Number.isInteger(n) && n >= 1 && n <= 180
  function restored(): Sprint | null {
    const saved = read('sprint')
    if (!isRecord(saved)) return null
    const {minutes, end, left, base, words, day} = saved
    const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
    if (!valid(minutes) || !validMinutes(minutes) || !valid(end) || !valid(left) ||
        !valid(base) || !valid(words) || typeof day !== 'string') return null
    return {minutes, end, left, base, words, day}
  }
  let sprint = restored()
  running = () => !!sprint?.end && sprint.end > Date.now()
  let timeout: number | undefined
  let recap = ''
  const remaining = (sprint: Sprint) => sprint.end ? Math.max(0, sprint.end - Date.now()) : sprint.left
  function wordCount(sprint: Sprint) {
    if (!sprint.end) return sprint.words
    // After flying west the local date can be behind the page being written.
    const through = iso(new Date(Math.min(Date.now(), sprint.end)))
    const firstDay = Math.max(0, getTotal(sprint.day) - sprint.base)
    return sprint.words + firstDay + (through <= sprint.day ? 0 : getTotal(through))
  }
  const isOpen = () => modal.open && modal.querySelector('#tool-sprint')

  function update() {
    clearTimeout(timeout)
    const button = $('[data-action="tool-timer"]')
    const left = sprint ? remaining(sprint) : 0
    if (sprint && left === 0) return finish()
    const time = clock(left)
    const status = sprint ? (sprint.end ? time + ' left' : 'paused at ' + time) : ''
    button.title = 'Writing sprint' + (sprint ? ', ' + status : '')
    button.setAttribute('aria-label', button.title)
    button.classList.toggle('tool-active', !!sprint)
    button.classList.toggle('tool-paused', !!sprint && !sprint.end)
    $('.tool-countdown', button).textContent = sprint ? time : ''
    const timer = isOpen() && modal.querySelector('#tool-remaining')
    if (sprint && timer) {
      timer.textContent = time
      $('#tool-words').textContent = plural(wordCount(sprint), 'word')
    }
    // Use the deadline so a background tab or a sleeping laptop cannot slow the clock.
    if (sprint?.end) timeout = setTimeout(update, left % 1000 || 1000)
  }

  function save() {
    if (!remember('sprint', sprint)) tell(host.platform === 'ios' ? 'The timer stops if you close Wordhoard.' : 'The timer only runs in this tab.')
    update()
  }

  function finish() {
    if (!sprint) return
    const elapsed = clock(sprint.minutes * 60000 - remaining(sprint))
    recap = plural(wordCount(sprint), 'word') + ' in ' + elapsed
    sprint = null
    save()
    if (isOpen()) show()
    else tell('Sprint complete · ' + recap, 5500)
  }

  function updatePresets(input: HTMLInputElement) {
    for (const preset of modal.querySelectorAll<HTMLButtonElement>('[data-minutes]')) {
      preset.setAttribute('aria-pressed', String(preset.dataset.minutes === input.value))
    }
  }

  function show() {
    if (sprint) {
      const paused = !sprint.end
      popup('Writing sprint', `
        <div id="tool-sprint" class="tool-running">
          <p>${paused ? 'Paused' : 'Time left'}</p>
          <div role="timer" id="tool-remaining">${clock(remaining(sprint))}</div>
          <p id="tool-words">${plural(wordCount(sprint), 'word')}</p>
          <div class="tool-actions">
            ${btn('tool-finish', 'End sprint', 'square')}
            ${btn('tool-toggle', paused ? 'Resume' : 'Pause', paused ? 'play' : 'pause', 'btn primary', 'autofocus')}
          </div>
        </div>`)
      return
    }
    const last = read('sprint-minutes', 25)
    const minutes = validMinutes(last) ? last : 25
    popup('Writing sprint', `
      <form id="tool-sprint">
        ${recap ? '<p class="tool-recap" role="status">Last sprint · ' + escape(recap) + '</p>' : ''}
        <div class="tool-choices" role="group" aria-label="Sprint duration">
          ${presets.map(m => btn('tool-minutes', m + ' min', '', 'btn', 'data-minutes="' + m + '"')).join('')}
        </div>
        <label class="tool-duration">Minutes
          <input type="number" id="tool-minutes" required inputmode="numeric" min="1" max="180" step="1" value="${minutes}">
        </label>
        <div class="tool-actions">
          <button class="btn primary" type="submit">${icon('play')}Start sprint</button>
        </div>
      </form>`)
    const input = $<HTMLInputElement>('#tool-minutes')
    input.oninput = () => updatePresets(input)
    updatePresets(input)
    $<HTMLFormElement>('#tool-sprint').onsubmit = event => {
      event.preventDefault()
      const minutes = input.valueAsNumber
      if (!validMinutes(minutes)) return
      remember('sprint-minutes', minutes)
      const left = minutes * 60000
      const day = writingToday(entries)
      sprint = { minutes, left, end: Date.now() + left, words: 0, base: getTotal(day), day }
      save()
      dismiss()
      tell('Sprint started · ' + plural(minutes, 'minute'))
    }
  }

  // Another window may start, pause or end the same timer.
  window.addEventListener('storage', event => {
    if (event.key !== 'ink:sprint') return
    sprint = restored()
    update()
    if (isOpen()) show()
  })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update() })
  function turn(sprint: Sprint) {
    if (sprint.end) {
      sprint.words = wordCount(sprint)
      sprint.left = remaining(sprint)
      sprint.end = 0
    } else {
      sprint.day = writingToday(entries)
      sprint.base = getTotal(sprint.day)
      sprint.end = Date.now() + sprint.left
    }
    save()
  }
  let resting = false
  rest = on => {
    const due = on ? running() : resting && !!sprint && !sprint.end
    resting = on && due
    if (due && sprint) turn(sprint)
    return due
  }
  update()
  return {
    timer: show,
    minutes(button: HTMLButtonElement) {
      const input = $<HTMLInputElement>('#tool-minutes')
      input.value = button.dataset.minutes ?? ''
      updatePresets(input)
    },
    toggle() {
      if (!sprint) return
      turn(sprint)
      show()
    },
    finish,
  }
}

// Recorded ambience (public/sounds, two takes each) plays as an endless,
// never-repeating mix. Brown noise stays procedural.
interface Sound {
  title: string
  icon: string
  create(context: AudioContext, onFailure: () => void): Player
  music?: boolean
}
interface Session { sound: Sound, context: AudioContext, player?: Player }

declare global {
  interface Window { webkitAudioContext?: typeof AudioContext }
}

const takes = (name: string) => createRecording([1, 2].map(n => `/sounds/${name}-${n}.mp3`))
const pieces = (name: string) => createPlaylist([1, 2, 3, 4].map(n => `/sounds/${name}-${n}.mp3`))
const sounds: Sound[] = [
  { title: 'Rain', icon: 'cloud-rain', create: takes('rain') },
  { title: 'Fireplace', icon: 'flame', create: takes('fire') },
  { title: 'Ocean', icon: 'waves', create: takes('ocean') },
  { title: 'Forest', icon: 'leaf', create: takes('forest') },
  { title: 'Night', icon: 'moon', create: takes('night') },
  { title: 'Café', icon: 'coffee', create: takes('cafe') },
  { title: 'Brown noise', icon: 'audio-lines', create: createBrownNoise },
  // Six-minute instrumental pieces, four of each, played in a shuffled order
  // that crossfades from one into the next.
  { title: 'Piano', icon: 'piano', music: true, create: pieces('piano') },
  { title: 'Ambient music', icon: 'music', music: true, create: pieces('ambient') },
  { title: 'Lo-fi', icon: 'headphones', music: true, create: pieces('lofi') },
]

function ambience() {
  let active: Session | null = null
  const previous = read('volume', 30)
  let volume = Number.isInteger(previous) && previous >= 0 && previous <= 100 ? previous : 30

  function update() {
    const button = $('[data-action="tool-sounds"]')
    const playing = active?.sound.title
    button.classList.toggle('tool-active', !!playing)
    button.title = playing ? 'Ambient sounds, playing ' + playing : 'Ambient sounds'
    button.setAttribute('aria-label', button.title)
    for (const item of modal.querySelectorAll<HTMLButtonElement>('[data-track]')) {
      const sound = sounds[Number(item.dataset.track)]
      if (!sound) continue
      const playing = active?.sound === sound
      item.setAttribute('aria-pressed', String(playing))
      item.title = (playing ? 'Stop ' : 'Play ') + sound.title
      $('.tool-play', item).innerHTML = icon(playing ? 'square' : 'play')
    }
  }

  function stop() {
    if (!active) return
    active.player?.stop()
    active.context.close().catch(() => {})
    active = null
    update()
  }

  window.addEventListener('pagehide', stop)
  return {
    sounds() {
      popup('Ambient sounds', `
        <div class="tool-tracks">
          ${sounds.map((sound, i) => `${sound.music && !sounds[i - 1]?.music ? '<h3 class="tool-heading">Music</h3>' : ''}<button type="button" data-action="tool-track" data-track="${i}">
            ${icon(sound.icon)}${sound.title}<span class="tool-play"></span></button>`).join('')}
        </div>
        <label class="tool-volume">Volume
          <input type="range" min="0" max="100" step="1" value="${volume}" aria-label="Volume">
          <output>${volume}%</output>
        </label>
        <p id="tool-audio-error" role="alert"></p>`)
      const slider = $<HTMLInputElement>('.tool-volume input')
      slider.oninput = () => {
        volume = slider.valueAsNumber
        $('.tool-volume output').textContent = volume + '%'
        active?.player?.setVolume(volume / 100)
        remember('volume', volume)
      }
      update()
    },
    async track(button: HTMLButtonElement) {
      const sound = sounds[Number(button.dataset.track)]
      if (!sound) return
      const same = active?.sound === sound
      stop()
      $('#tool-audio-error').textContent = ''
      if (same) return
      let session: Session | undefined
      function fail(message: string) {
        if (session && session !== active) return
        stop()
        const alert = modal.querySelector('#tool-audio-error')
        if (modal.open && alert) alert.textContent = message
        else tell(message)
      }
      try {
        const Audio = window.AudioContext || window.webkitAudioContext
        session = { sound, context: new Audio() }
        active = session
        update()
        await session.context.resume()
        if (session !== active) return
        session.player = sound.create(session.context, () => fail(sound.title + ' stopped. A recording couldn’t play.'))
        session.player.setVolume(volume / 100)
        await session.player.start()
      } catch {
        fail('Audio couldn’t start. Check sound permissions for this page.')
      }
    },
  }
}

export function setupTools({ getTotal, setPrompt }: ToolOptions) {
  const dock = $('#tools')
  dock.insertAdjacentHTML('beforeend',
    ib('tool-warmup', 'lightbulb', 'Writing warm-up', 'aria-haspopup="dialog"') +
    ib('tool-timer', 'timer', 'Writing sprint', 'aria-haspopup="dialog"') +
    (host.can.sounds ? ib('tool-sounds', 'headphones', 'Ambient sounds', 'aria-haspopup="dialog"') : ''))
  $('[data-action="tool-timer"]', dock).insertAdjacentHTML('beforeend', '<span class="tool-countdown"></span>')
  const handlers: Record<string, (button: HTMLButtonElement) => void> = { ...warmups(setPrompt), ...sprints(getTotal), ...ambience() }
  return (action: string, button: HTMLButtonElement) => handlers[action.slice(5)]?.(button)
}
