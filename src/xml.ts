// A small reader for the XML in Word and OpenDocument files. It walks the
// text once without building a tree, so a long novel stays cheap. It never
// loads anything. These files have no business declaring entities, so a
// document type declaration is refused outright.
export class XmlError extends Error {}

export type Attribute = (name: string) => string | undefined
export interface XmlHandler {
  // Return true to skip everything inside this element.
  open?: (name: string, attribute: Attribute, parents: readonly string[]) => boolean | void
  close?: (name: string, parents: readonly string[]) => void
  text?: (text: string, parents: readonly string[]) => void
}

const entities: Record<string, string> = {amp:'&', lt:'<', gt:'>', quot:'"', apos:"'"}
const decode = (text: string) => !text.includes('&') ? text :
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{1,8}));/gi, (raw, decimal?: string, hex?: string, name?: string) => {
    if (name) return entities[name] ?? raw
    const code = decimal ? Number(decimal) : parseInt(hex ?? '', 16)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : '�'
  })

// `namespaces` gives each address the short name the handler expects, no
// matter which prefix the file uses for it.
export function readXml(source: string, namespaces: (uri: string) => string | undefined, handler: XmlHandler) {
  const parents: string[] = [], raw: string[] = [], scopes: (Map<string, string> | undefined)[] = []
  let scope = new Map<string, string>([['xml', 'xml']])
  let pos = 0, skip = 0
  const names = new Map<string, string>()
  function rename(name: string, attribute = false) {
    const colon = name.indexOf(':')
    if (colon < 0 && attribute) return name
    const prefix = scope.get(colon < 0 ? '' : name.slice(0, colon))
    return prefix === undefined ? name : prefix ? prefix + ':' + name.slice(colon + 1) : name.slice(colon + 1)
  }
  const element = (name: string) => {
    let known = names.get(name)
    if (known === undefined) names.set(name, known = rename(name))
    return known
  }
  function attributes(text: string) {
    const list: [string, string][] = []
    let at = 0
    for (;;) {
      const equals = text.indexOf('=', at)
      if (equals < 0) return list
      const open = text.slice(equals + 1, equals + 20).search(/["']/)
      if (open < 0) throw new XmlError('Unquoted attribute')
      const start = equals + 1 + open, end = text.indexOf(text.charAt(start), start + 1)
      if (end < 0) throw new XmlError('Unfinished attribute')
      list.push([text.slice(at, equals).trim(), text.slice(start + 1, end)])
      at = end + 1
    }
  }
  function flush(text: string) {
    if (!skip && text) handler.text?.(text, parents)
  }
  const after = (end: string, from: number) => {
    const at = source.indexOf(end, from)
    if (at < 0) throw new XmlError('Unfinished markup')
    return at
  }

  // Remember where the next quotes are. Searching again from every tag
  // would read the rest of the file each time.
  let double = -1, single = -1
  const next = (quote: string, from: number) => {
    const at = source.indexOf(quote, from)
    return at < 0 ? Infinity : at
  }
  let seen = false
  while (pos < source.length) {
    const start = source.indexOf('<', pos)
    if (start < 0) break
    if (start > pos && parents.length) flush(decode(source.slice(pos, start)))
    if (source.startsWith('<!--', start)) { pos = after('-->', start + 4) + 3; continue }
    if (source.startsWith('<![CDATA[', start)) {
      const end = after(']]>', start)
      flush(source.slice(start + 9, end))
      pos = end + 3
      continue
    }
    if (source[start + 1] === '?') { pos = after('?>', start) + 2; continue }
    if (source[start + 1] === '!') throw new XmlError('Document type declaration')
    // A quoted value can contain ">".
    let end = after('>', start)
    for (let quote = start; ;) {
      if (double < quote) double = next('"', quote)
      if (single < quote) single = next("'", quote)
      const open = Math.min(double, single)
      if (open > end) break
      quote = after(source.charAt(open), open + 1) + 1
      if (quote > end) end = after('>', quote)
    }
    pos = end + 1
    if (source[start + 1] === '/') {
      const name = source.slice(start + 2, end).trim()
      if (raw.pop() !== name) throw new XmlError('Mismatched tags')
      const known = parents.pop() ?? ''
      if (skip) skip--
      else handler.close?.(known, parents)
      const outer = scopes.pop()
      if (outer) { scope = outer; names.clear() }
      continue
    }
    const empty = source[end - 1] === '/', body = source.slice(start + 1, empty ? end - 1 : end)
    const space = body.search(/\s/), name = space < 0 ? body : body.slice(0, space), rest = space < 0 ? '' : body.slice(space)
    if (!name) throw new XmlError('Empty tag')
    seen = true
    if (raw.length > 4000) throw new XmlError('Too deep')
    let outer: Map<string, string> | undefined
    if (rest.includes('xmlns')) {
      for (const [key, value] of attributes(rest)) {
        if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue
        if (!outer) { outer = scope; scope = new Map(scope); names.clear() }
        scope.set(key.slice(6), namespaces(decode(value)) ?? '?')
      }
    }
    const known = element(name)
    let list: [string, string][] | undefined
    const ignored = !!skip || handler.open?.(known, key => {
      if (!rest) return
      list ??= attributes(rest).map(([key, value]) => [rename(key, true), value])
      const found = list.find(([name]) => name === key)
      return found && decode(found[1])
    }, parents) === true
    if (empty) {
      if (!ignored) handler.close?.(known, parents)
      if (outer) { scope = outer; names.clear() }
    } else {
      raw.push(name)
      parents.push(known)
      scopes.push(outer)
      if (ignored) skip++
    }
  }
  if (raw.length || !seen) throw new XmlError('Unfinished document')
}
