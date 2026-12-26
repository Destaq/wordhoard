// Run in the page world with WKWebView.callAsyncJavaScript. The selected
// transport must run the unmodified app, including the local module workers.
async function runSelfTest(quick: boolean) {
  interface Check { check: string, ok: boolean, detail?: string }
  type Outcome = boolean | string
  const results: Check[] = []
  async function check(name: string, run: () => Outcome | Promise<Outcome>) {
    let timer: number | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Timed out')), 15000)
      })
      const result = await Promise.race([run(), timeout])
      if (result !== true) throw Error(String(result))
      results.push({ check: name, ok: true })
    } catch (error) {
      results.push({ check: name, ok: false, detail: String(error) })
    } finally {
      clearTimeout(timer)
    }
  }

  await check('secureContext', () => isSecureContext || 'WebKit did not give this origin a secure context')
  await check('crypto.randomUUID', () => /^[0-9a-f-]{36}$/.test(crypto.randomUUID()))
  if (quick && results.some(r => !r.ok)) return JSON.stringify(results)

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  // The iPhone and iPad app leaves out sounds and dictation, and says so. The
  // Mac app sets no such value and runs every check.
  const host: unknown = Reflect.get(window, 'wordhoardHost')
  const can = isRecord(host) && isRecord(host.can) ? host.can : {}
  const sounds = can.sounds !== false, dictation = can.dictation !== false

  async function worker(path: string, payload: unknown, verify: (data: Record<string, unknown>) => boolean, query?: string) {
    const task = new Worker(path, {type: 'module'})
    try {
      const data = await new Promise<unknown>((resolve, reject) => {
        task.onmessage = e => {
          if (e.data === null && query) task.postMessage({id: 1, query, limit: 30})
          else resolve(e.data)
        }
        task.onerror = e => reject(Error(e.message || 'Module worker failed to load'))
        task.postMessage(payload)
      })
      return isRecord(data) && verify(data)
    } finally {
      task.terminate()
    }
  }

  async function launchHeaders() {
    const headers: Record<string, string> = {}
    if (location.protocol === 'http:') {
      // Navigation can finish while the app is verifying the launch key.
      for (let i = 0; i < 100 && !sessionStorage.getItem('ink:launch'); i++) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      const key = sessionStorage.getItem('ink:launch')
      if (!key || location.hash) throw Error('Launch key did not move to session storage')
      headers['X-Wordhoard-Key'] = key
    }
    return headers
  }

  async function api(path: string, method = 'GET', data?: unknown) {
    const headers = new Headers(await launchHeaders())
    if (data) headers.set('Content-Type', 'application/json')
    const response = await fetch('/api/' + path, {
      method, headers, credentials: 'omit', redirect: 'error',
      body: data ? JSON.stringify(data) : undefined
    })
    if (!response.ok) throw Error('HTTP ' + response.status)
    const json: unknown = await response.json()
    if (!isRecord(json)) throw Error('Invalid API response')
    return json
  }

  async function entries() {
    const {entries} = await api('entries')
    if (!Array.isArray(entries)) throw Error('Expected a list of journal entries')
    return entries.map((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.date !== 'string' ||
          typeof entry.revision !== 'number' || typeof entry.text !== 'string') throw Error('Invalid journal entry')
      return {date: entry.date, revision: entry.revision, text: entry.text}
    })
  }

  function once(element: HTMLAudioElement, event: 'canplaythrough' | 'seeked') {
    return new Promise<Event>((resolve, reject) => {
      element.addEventListener(event, resolve, {once: true})
      element.addEventListener('error', () => reject(Error(element.error?.message || 'Media error')), {once: true})
    })
  }

  const piano = '/sounds/piano-1.mp3'
  const audio = new Audio()
  audio.preload = 'auto'
  audio.volume = 0
  try {
    await Promise.all([
      check('localStorage', () => {
        const key = 'wordhoard:probe'
        localStorage.setItem(key, 'Příběh')
        const saved = localStorage.getItem(key)
        localStorage.removeItem(key)
        return saved === 'Příběh' && localStorage.getItem(key) === null
      }),
      quick || check('typeset PDF', async () => {
        // This file is compiled on its own, so describe the modules here.
        interface Modules {
          readBook(project: unknown): unknown
          canvasDraw(): unknown
          bookPdf(book: unknown, options: unknown): Promise<{pages: number, missing: number, file: Uint8Array}>
        }
        const parts = await Promise.all(['book-content', 'book-pdf', 'pdf'].map(name => import(`/js/${name}.js`) as Promise<Partial<Modules>>))
        const {readBook, bookPdf, canvasDraw} = Object.assign({}, ...parts) as Modules
        const load = async (path: string) => new Uint8Array(await (await fetch('/' + path)).arrayBuffer())
        const {pages, missing, file} = await bookPdf(readBook({kind:'story', title:'Příběh', chapters:[{title:'', text:'Dvě *slova* a 春。'}]}),
          {size:'a5', load, draw:canvasDraw()})
        return pages === 1 && !missing && new TextDecoder().decode(file.subarray(0, 5)) === '%PDF-'
      }),
      check('insights.js worker', () => worker('/js/insights.js', {parts: ['Two words.'], byChapter: true},
        data => data.total === 2)),
      check('stats-worker.js dated drafts', async () => worker('/js/stats-worker.js',
        {project: {id: 'probe', chapters: []}, today: '2024-02-29', headers: await launchHeaders()},
        data => !data.historyUnavailable && Array.isArray(data.days))),
      check('badges.js worker', () => worker('/js/badges.js', {days: [], books: [], today: '2024-02-29'},
        data => isRecord(data.totals) && data.totals.days === 0 && Array.isArray(data.badges) && data.badges.length > 0)),
      quick || check('search.js worker', () => worker('/js/search.js',
        [{date: '2024-02-29', text: 'The **river** rose.', title: '', updatedAt: 0}],
        data => data.id === 1 && isRecord(data.page) && data.page.total === 1, 'river')),
      check('fetch PUT and GET', async () => {
        const date = '2024-02-29'
        const current = (await entries()).find(e => e.date === date)
        const revision = current?.revision || 0
        const text = 'Řeka 📝 ' + (revision + 1)
        const saved = await api('entries/' + date, 'PUT', {text, revision})
        const read = (await entries()).find(e => e.date === date)
        return saved.revision === revision + 1 && read?.revision === saved.revision && read.text === text
      }),
      check('fetch POST', async () => {
        const taken = new Set((await entries()).map(e => e.date))
        const day = new Date('2000-01-01')
        while (taken.has(day.toISOString().slice(0, 10))) day.setUTCDate(day.getUTCDate() + 1)
        const date = day.toISOString().slice(0, 10), text = 'Imported ✒'
        const report = await api('import', 'POST', {entries: [{date, text}]})
        const read = (await entries()).find(e => e.date === date)
        return report.imported === 1 && read?.text === text
      }),
      check('app and flush', async () => {
        // A module with a top-level await can still be starting after the load event.
        for (let i = 0; i < 100 && typeof window.wordhoard?.flush !== 'function'; i++) await new Promise(r => setTimeout(r, 100))
        if (typeof window.wordhoard?.flush !== 'function') return 'App module did not start'
        for (let i = 0; i < 100 && !document.querySelector('#editor'); i++) {
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        const editor = document.querySelector('#editor')
        if (!editor || !('value' in editor)) return 'Editor did not open'
        const text = 'An unsaved edit ' + Date.now()
        editor.value = text
        editor.dispatchEvent(new Event('input', {bubbles: true}))
        return await window.wordhoard.flush() && (await entries()).some(e => e.text === text)
      }),
      !sounds || check('media range', async () => {
        const response = await fetch(piano, {headers: {Range: 'bytes=7-16'}})
        return response.status === 206 && !!response.headers.get('Content-Range')?.startsWith('bytes 7-16/') &&
          (await response.arrayBuffer()).byteLength === 10
      }),
      // Playback depends on the page being in a window, not on the transport, so
      // only the full self-test (which shows one) plays audio; launch never does.
      quick || !sounds || check('audio canplaythrough', async () => {
        const ready = once(audio, 'canplaythrough')
        audio.src = piano
        await Promise.all([ready, audio.play()])
        return audio.duration > 300
      }),
      !sounds || check('decodeAudioData', async () => {
        const ctx = new AudioContext()
        try {
          const response = await fetch('/sounds/rain-1.mp3')
          const buffer = await ctx.decodeAudioData(await response.arrayBuffer())
          return buffer.duration > 10
        } finally {
          await ctx.close()
        }
      })
    ])
    if (!quick) await check('dictation input and undo', async () => {
      interface Writer extends HTMLElement {
        value: string
        setSelectionRange(start: number, end: number): void
        insertText(text: string): void
        undo(): void
      }
      const editor = document.querySelector<Writer>('#editor')
      if (!editor) return 'No editor'
      editor.focus()
      const value = () => editor.value
      const before = value()
      editor.setSelectionRange(0, before.length)
      let type = ''
      editor.addEventListener('input', event => { type = event.inputType }, {once: true})
      editor.insertText('One\ntwo')
      if (type !== 'insertText' || value() !== 'One\ntwo') return 'Expected a typed edit'
      // WebKit can commit a replacement with dataTransfer and null data.
      editor.setSelectionRange(0, editor.value.length)
      const dataTransfer = new DataTransfer()
      dataTransfer.setData('text/plain', 'Three\nfour')
      const replacement = new InputEvent('beforeinput', {
        bubbles: true, cancelable: true, inputType: 'insertReplacementText', dataTransfer,
      })
      // If the constructor omits the transfer on a synthetic event, supply
      // it explicitly to model the null-data event from a native correction.
      if (!replacement.dataTransfer) Object.defineProperty(replacement, 'dataTransfer', {value: dataTransfer})
      if (editor.dispatchEvent(replacement) || value() !== 'Three\nfour') return 'Lost replacement'
      editor.undo()
      if (editor.value !== 'One\ntwo') return 'Lost initial phrase'
      editor.undo()
      return editor.value === before && await window.wordhoard?.flush() === true
    })
    if (!quick && dictation) await check('zoomed dictation preview', async () => {
      const editor = document.querySelector<HTMLElement & {value: string, setSelectionRange(a: number, b: number): void}>('#editor')
      const mic = document.querySelector<HTMLButtonElement>('#dictate')
      const preview = document.querySelector<HTMLElement>('#dictation-preview'), dock = document.querySelector('#dock')
      if (!editor || !mic || !preview || !dock) return 'Missing dictation controls'
      if (Math.abs(innerWidth - 375) > 1 || Math.abs(innerHeight - 250) > 1) return 'Unexpected zoomed viewport'
      // Dictation refuses to start in a hidden page, as it should.
      // Give an occluded probe window a moment to become visible.
      for (let i = 0; i < 40 && document.hidden; i++) await new Promise(r => setTimeout(r, 50))
      editor.focus()
      editor.value = 'She said “*bad*.”\n\nAnother line'
      editor.dispatchEvent(new Event('input', {bubbles: true}))
      const at = editor.value.indexOf('bad')
      editor.setSelectionRange(at, at + 3)
      mic.click()
      const session = mic.dataset.session
      if (!session) {
        const open = [...document.querySelectorAll('dialog[open]')].map(d => d.id || d.className || 'dialog')
        return `Dictation did not start (hidden: ${document.hidden}, open: ${open.join(',') || 'none'}, ` +
          `focus: ${document.activeElement?.id || document.activeElement?.tagName}, active: ${mic.classList.contains('tool-active')})`
      }
      const emit = (kind: string, text = '') => window.dispatchEvent(
        new CustomEvent('wordhoard-native', {detail: {kind, text, session}}))
      try {
        emit('final', 'very')
        editor.setSelectionRange(0, 0)
        // Measure the actual italic word independently of the editor's
        // Markdown offsets, selection and caretRect implementation.
        const word = editor.querySelector('em')
        if (word?.textContent !== 'very') return 'Missing formatted phrase'
        const range = document.createRange()
        range.selectNodeContents(word)
        await document.fonts.ready
        const bottom = dock.getBoundingClientRect().top
        for (const top of [20, 85, bottom - range.getBoundingClientRect().height - 4]) {
          scrollBy(0, range.getBoundingClientRect().top - top)
          const anchor = range.getBoundingClientRect()
          const long = top === 85
          emit('preview', long ? 'Long preview '.repeat(40) : 'next')
          const box = preview.getBoundingClientRect()
          if (Math.abs(anchor.top - top) > 2 || !box.width || !box.height || box.left < 0 ||
              box.right > innerWidth || box.top < 0 || box.bottom > bottom) return 'Preview out of view at ' + top
          if (long) {
            if (box.bottom > anchor.top || !preview.scrollTop ||
                preview.scrollHeight - preview.scrollTop > preview.clientHeight + 2) return 'Last words hidden'
          } else if (Math.abs(box.left - anchor.right) > 2 ||
              Math.abs((top === 20 ? box.top - anchor.bottom : anchor.top - box.bottom) - 3) > 2) {
            return 'Preview misplaced at ' + top
          }
        }
        return true
      } finally {
        emit('preview')
        emit('stopped')
        await window.wordhoard?.flush()
      }
    })
    if (!quick) await check('sanitized heading and list structure', () => {
      // Printing builds the same sanitized HTML as Reading view. Inspect
      // each leading block in WebKit without printing or saving the samples.
      const editor = document.querySelector('#editor')
      if (!editor || !('value' in editor)) return 'Editor did not open'
      const original = editor.value
      try {
        for (const [source, selector, text] of [
          ['#### Four', 'h4', 'Four'],
          ['3. Three\n4. Four', 'ol[start="3"] > li:nth-child(2)', 'Four'],
        ] as const) {
          editor.value = source
          window.dispatchEvent(new Event('beforeprint'))
          const block = document.querySelector('#print-copy > ' + selector)
          window.dispatchEvent(new Event('afterprint'))
          if (block?.textContent !== text) return 'Missing ' + selector
        }
        return true
      } finally {
        editor.value = original
      }
    })
    if (!quick && sounds) await check('audio seek 300s', async () => {
      if (!(audio.duration > 300)) return 'No playable six-minute track'
      audio.pause()
      const sought = once(audio, 'seeked')
      audio.currentTime = 300
      await sought
      return Math.abs(audio.currentTime - 300) < 1
    })
  } finally {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  return JSON.stringify(results)
}
