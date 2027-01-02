import type { Entry, Project } from './types.ts'
import type { Recovery } from './store.ts'
import { fullDate } from './journal.ts'
import { markdown } from './markdown.ts'
import { isWhole } from './articles.ts'
import { chapterName, workOf } from './scenes.ts'
import { saves } from './host.ts'
import { btn, escape } from './ui.ts'

type Saved = { entry?: Entry, project?: Project }
interface Passage {
  name: string, unsaved: string, saved: string
  // What the writer can put back by itself.
  part?: string
  // Not in the journal any more, so there is nothing to replace.
  missing?: boolean
  // Holds everything the saved version does, so using it takes nothing away.
  adds?: boolean
}

// Is one text the other with something put in at a single place?
function extended(text: string, from: string) {
  let start = 0, end = 0
  while (start < from.length && text[start] === from[start]) start++
  while (end < from.length - start && text.at(-1 - end) === from.at(-1 - end)) end++
  return start + end === from.length
}

// The passages where a draft and the journal hold different words. A draft
// that only differs in counts or times has nothing to show the writer. Once
// the journal has moved on, the rest of a manuscript's draft is only an old
// copy, so leave out whatever the draft didn't change itself.
export function differences({project, entry, loose, changed, used}: Omit<Recovery, 'when' | 'key' | 'retained' | 'editedChapter'>, saved: Saved, stale: boolean): Passage[] {
  if (loose) return entry ? [{name: entry.title ?? '', unsaved: entry.text, saved: ''}] : []
  const found: Passage[] = []
  const lost = (part: string) => !stale || !changed || changed.includes(part)
  // A copy from before the last saves can hold nothing but saved words.
  const kept = (text: string, saved: string) => stale && extended(saved, text)
  if (entry && !used?.includes('page') && (!project || lost('page'))) {
    const text = saved.entry?.text ?? '', title = saved.entry?.title ?? '', part = 'page'
    if (entry.text !== text) {
      if (!kept(entry.text, text)) found.push({name: entry.title || fullDate(entry.date), unsaved: entry.text, saved: text, part, adds: extended(entry.text, text)})
    }
    else if ((entry.title ?? '') !== title) found.push({name: 'Title for ' + fullDate(entry.date), unsaved: entry.title ?? '', saved: title, part})
  }
  if (!project) return found
  const before = new Map(saved.project?.chapters.map(c => [c.id, c]))
  if (saved.project && project.title !== saved.project.title && lost('title'))
    found.push({name: workOf(project) === 'article' ? 'Article title' : 'Manuscript title', unsaved: project.title, saved: saved.project.title})
  for (const chapter of project.chapters) {
    const old = before.get(chapter.id), part = chapter.id
    if (used?.includes(part)) continue
    const name = isWhole(project) ? project.title : project.title + ' · ' + chapterName(project, chapter)
    if (old?.text !== chapter.text) {
      if (lost(part) && !kept(chapter.text, old?.text ?? ''))
        found.push({name, unsaved: chapter.text, saved: old?.text ?? '', part, missing: !old, adds: extended(chapter.text, old?.text ?? '')})
    } else if (old.title !== chapter.title && lost('title:' + part))
      found.push({name, unsaved: chapter.title, saved: old.title, part})
  }
  // Chapters removed or put in another order. An old copy that doesn't say
  // what it changed is no sign of that.
  if (!found.length && saved.project && (!stale || changed?.includes('order')) &&
      project.chapters.map(c => c.id).join() !== saved.project.chapters.map(c => c.id).join())
    found.push({name: project.title, unsaved: project.chapters.map(c => '- ' + chapterName(project, c)).join('\n'),
      saved: saved.project.chapters.map(c => '- ' + chapterName(saved.project!, c)).join('\n')})
  return found
}

export function draftView(draft: Recovery, passages: Passage[], use: 'none' | 'finish' | 'replace') {
  const attrs = `data-key="${escape(draft.key)}"`, when = new Date(draft.when).toLocaleString()
  const prose = (text: string) => `<article class="prose">${markdown(text) || '<p class="muted">Nothing written.</p>'}</article>`
  // Without its list of changes, a draft may be showing words saved long ago.
  const unsure = use === 'replace' && !!draft.project && !draft.changed
  const replace = ({part, missing, adds}: Passage) => use === 'replace' && part ? `<div class="actions">${
    btn('use-draft', missing ? 'Add this back' : adds ? 'Use the unsaved words' : 'Replace the saved version', 'history', 'btn primary', attrs + ` data-part="${escape(part)}"`)}</div>` : ''
  const body = draft.loose ? `<label>The last words you typed<textarea readonly rows="4">${escape(draft.entry?.text)}</textarea></label>
    <p class="hint">Copy these words to where you want them.</p>` :
    (unsure ? '<p class="hint">Some of this may be older than your saved version. Compare them first.</p>' : '') +
    passages.map(p => `<h3>${escape(p.name)}</h3><h4>${unsure ? 'In this draft' : 'Not saved'}</h4>${prose(p.unsaved)}
      <details><summary>Saved version</summary>${prose(p.saved)}</details>${replace(p)}`).join('')
  const hint = use === 'replace' && passages.some(p => p.part && !p.missing && !p.adds) ?
    '<p class="hint">Compare the two before you replace anything. The saved version stays in Version history.</p>' : ''
  return `<section class="unsaved-draft"><p class="hint">${escape(when)}</p>${body}${hint}
    <div class="actions">${use === 'finish' ? btn('use-draft', 'Use the unsaved words', 'history', 'btn primary', attrs) : ''}
      ${btn(draft.loose ? 'recover-text' : 'recover', saves('Download'), 'download', 'btn', attrs)}
      ${btn('discard-draft', 'Discard', '', 'text-btn', attrs + ` aria-label="Discard draft from ${escape(when)}"`)}</div></section>`
}
