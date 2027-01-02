import { isIconName, projectLook, type Project } from './types.ts'

// An article is stored as a book whose icon name begins with a marker. The
// versions already out refuse a kind they don't know, but they keep and sync
// an icon they don't know. To them it is a book with one chapter.
const marker = 'article'
type Look = Pick<Project, 'kind' | 'icon'>
export type Format = Project['kind'] | 'article'

const marked = (icon?: string) => icon === marker || !!icon?.startsWith(marker + '-')
const unmarked = (icon?: string) => marked(icon) ? icon?.slice(marker.length + 1) || undefined : icon
export const isArticle = ({kind, icon}: Look) => kind === 'book' && marked(icon)
export const formatOf = (project: Look): Format => isArticle(project) ? 'article' : project.kind
/** The icon the writer chose, or nothing for the standard one. */
export const ownIcon = ({icon}: Pick<Look, 'icon'>) => unmarked(icon)
/** How a project of this format stores its kind and the icon the writer chose. */
export function lookOf(format: Format, icon?: string): Look {
  const own = unmarked(icon), name = own ? marker + '-' + own : marker
  return format === 'article' ? {kind:'book', icon:isIconName(name) ? name : marker} : {kind:format, ...(own && {icon:own})}
}
/** What to take from an old version: its icon and scene breaks, in the format the project has now. */
export function oldLook(project: Look, old: Parameters<typeof projectLook>[0]) {
  const {icon, ...look} = projectLook(old), own = unmarked(icon)
  return {...look, ...(own && {icon:lookOf(formatOf(project), own).icon})}
}
/** How long it takes to read, at 230 words a minute. */
export const readingMinutes = (words: number) => words ? Math.max(1, Math.round(words / 230)) : 0
/** An article in one piece. One that was a book can have chapters, or a title on its only one. They show as sections. */
export const isWhole = (project: Look & {chapters: readonly {title?: string}[]}) =>
  isArticle(project) && project.chapters.length < 2 && !project.chapters[0]?.title
