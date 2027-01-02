import { laterDrawings, sharedDrawings } from './icon-names.ts'
import { formatOf, isArticle, ownIcon } from './articles.ts'
import { $, btn, escape as esc } from './ui.ts'
import { isSceneMark, type Project } from './types.ts'
import { asterisks } from './markdown.ts'

// How a manuscript looks: the icon beside its title and the mark for its
// scene breaks. Both are stored with the manuscript, never in its text.
type Look = Pick<Project, 'kind' | 'icon'>
const formats = {book:'book', story:'file-text', script:'clapperboard', article:'newspaper'} as const
export const standardIcon = (project: Look) => formats[formatOf(project)]
export const knownIcon = (name: string | undefined) => name !== undefined && (sharedDrawings.has(name) || laterDrawings.has(name))
/** The icon the writer chose, unless its name comes from a later version. */
export function chosenIcon(project: Look) {
  const icon = ownIcon(project)
  return knownIcon(icon) ? icon : undefined
}
export const projectIcon = (project: Look) => chosenIcon(project) ?? standardIcon(project)

const marks = [['', 'As typed', 'As typed'], [asterisks, '* * *', 'Asterisks'], ['⁂', '⁂', 'Asterism'], ['❧', '❧', 'Leaf'],
  ['blank', 'Blank space', 'Blank space']] as const
const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'})

// One short mark, counted as people see it. A family emoji is one character.
export const ownMark = (text: string) => {
  const mark = text.trim().normalize('NFC')
  return isSceneMark(mark) && /[^\p{C}\p{Z}\p{M}]/u.test(mark) && [...graphemes.segment(mark)].length <= 3 ? mark : undefined
}

// The scenes of a story have no break in the text to show as typed, only the
// mark that exports draw between them.
export function breakForm(project: Project) {
  const {kind, sceneBreak = ''} = project, unit = isArticle(project) ? 'section' : 'scene'
  const story = kind === 'story', list = story ? marks.slice(1) : marks, chosen = sceneBreak || (story ? asterisks : '')
  const own = !list.some(([mark]) => mark === chosen)
  const choice = (value: string, look: string, name: string, checked: boolean, field = '') =>
    `<label title="${name}"${field && ' class="own"'}><input type="radio" name="mark" value="${esc(value)}" aria-label="${name}"${checked ? ' checked autofocus' : ''}><span aria-hidden="true">${look}</span>${field}</label>`
  return `<form id="scene-breaks">
    <p>${story ? 'Choose the mark between scenes in PDFs and e‑books. To start a new scene, type *** or --- on a line of its own and press Return.' :
      `To start a new ${unit}, type *** or --- on a line of its own. Choose how that line looks in Wordhoard, PDFs and e‑books. Your text stays the same.`}</p>
    <fieldset class="choose marks" aria-label="${unit === 'section' ? 'Section' : 'Scene'} breaks">${list.map(([value, look, name]) =>
      choice(value, look, name, value === chosen)).join('')}${choice('own', 'Your own', 'Your own', own,
      `<input id="own-mark" autocomplete="off" maxlength="60" placeholder="Up to 3 characters" aria-label="Your own mark" value="${own ? esc(sceneBreak) : ''}">`)}</fieldset>
    <div class="actions"><button type="submit" class="btn primary">Save</button>${btn('close', 'Cancel')}</div>
  </form>`
}

// The new mark, or an empty string for breaks as typed. A form saved as it
// was opened keeps the stored mark, even one too long for the field.
export function readBreakForm({sceneBreak = ''}: Project) {
  const form = $<HTMLFormElement>('#scene-breaks'), field = $<HTMLInputElement>('#own-mark', form)
  const own = form.querySelector<HTMLInputElement>('[value=own]')
  field.oninput = () => { field.setCustomValidity(''); if (field.value && own) own.checked = true }
  form.onchange = () => field.setCustomValidity('')
  return () => {
    const picked = form.querySelector<HTMLInputElement>('[name=mark]:checked'), mark = picked?.value ?? ''
    if (picked?.defaultChecked && field.value === field.defaultValue) return sceneBreak
    if (mark !== 'own') return mark
    const typed = ownMark(field.value)
    if (typed) return typed
    field.setCustomValidity('Enter an emoji or up to 3 characters.')
    field.reportValidity()
  }
}
