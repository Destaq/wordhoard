import { countLabel, pageDate, wordCount } from './writing.ts'
import { celebrate } from './celebrate.ts'
import { setupRobin } from './robin.ts'

function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error('Missing element: ' + selector)
  return element
}

function setupPage() {
  const today = new Date()
  get('#date').textContent = pageDate(today)
  get('.strip .today').textContent = String(today.getDate())

  const editor = get('#editor')
  const count = get('#count')
  const progress = get<HTMLProgressElement>('progress')
  const announcement = get('#announcement')
  let earned = false
  let timer: number | undefined

  editor.addEventListener('input', () => {
    const text = editor.innerText
    editor.classList.toggle('blank', !text || text === '\n')
    const words = wordCount(text)
    const label = countLabel(words)

    // Wait for a pause before announcing a new count.
    clearTimeout(timer)
    if (announcement.textContent !== label) {
      timer = setTimeout(() => { announcement.textContent = label }, 1500)
    }
    if (count.textContent === label) return
    count.textContent = label
    progress.value = Math.min(words, progress.max)
    if (words >= 5 && !earned) {
      earned = true
      celebrate('nest', editor)
    }
  })

  const show = get<HTMLButtonElement>('#show')
  show.addEventListener('click', () => celebrate('robin', show))
}

function setupSounds() {
  const preview = new Audio()
  let current: HTMLButtonElement | undefined

  function update() {
    if (!current) return
    const playing = !preview.paused && !preview.ended
    current.classList.toggle('playing', playing)
    current.setAttribute('aria-label', (playing ? 'Pause ' : 'Play ') + current.textContent + ' preview')
  }

  preview.addEventListener('play', update)
  preview.addEventListener('pause', update)
  preview.addEventListener('ended', update)
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-sound]')) {
    button.addEventListener('click', () => {
      if (current !== button) {
        preview.pause()
        update()
        current = button
        preview.src = 'assets/sounds/' + button.dataset.sound + '.mp3'
      } else if (!preview.paused) {
        preview.pause()
        return
      }
      preview.play().catch(update)
    })
  }
}

setupPage()
setupSounds()
setupRobin(get('.robin'), get('.demo .sheet'), get('.requirements'))
