// Just the line blocks, selection and event interfaces createEditor uses in
// Node. The editor still owns the Markdown, offsets, edits, events and history.
export function editorDOM() {
  class TextNode {
    data: string
    parentNode: Control
    constructor(data: string, parent: Control) { this.data = data; this.parentNode = parent }
    get textContent() { return this.data }
  }
  class Control extends EventTarget {
    nodeName: string
    id = ''
    className = ''
    isConnected = true
    hidden = false
    offsetWidth = 72
    offsetHeight = 40
    style = {left: '', top: '', height: '', setProperty() {}}
    dataset: Record<string, string> = {}
    parentNode?: Control
    childNodes: (TextNode | Control)[] = []
    onclick?: () => void
    constructor(tag = 'div') { super(); this.nodeName = tag.toUpperCase() }
    classList = {
      contains: (name: string) => this.className.split(' ').includes(name),
      add: (name: string) => { this.className += ' ' + name },
      remove: (name: string) => { this.className = this.className.split(' ').filter(c => c !== name).join(' ') },
      toggle: (name: string, on: boolean) => {
        this.classList.remove(name)
        if (on) this.classList.add(name)
      },
    }
    get children(): Control[] { return this.childNodes.filter(node => node instanceof Control) }
    get firstChild() { return this.childNodes[0] }
    get lastChild() { return this.childNodes.at(-1) }
    get textContent(): string { return this.childNodes.map(c => c.textContent).join('') }
    set textContent(s: string) { this.childNodes = [new TextNode(s, this)] }
    get innerHTML() { return this.textContent }
    set innerHTML(html: string) { this.textContent = html === '<br>' ? '' : html }
    setAttribute() {}
    querySelector() { return null }
    getElementsByTagName() { return [] }
    getBoundingClientRect() { return {top: 100, bottom: 120, left: 12} }
    contains(node: TextNode | Control | null): boolean {
      return node === this || !!node?.parentNode && this.contains(node.parentNode)
    }
    replaceChildren(...items: Control[]) {
      this.childNodes = items.flatMap(item => item.nodeName === '#FRAGMENT' ? item.children : item)
      for (const item of this.childNodes) item.parentNode = this
    }
    append(...items: Control[]) { this.replaceChildren(...this.children, ...items) }
    prepend(...items: Control[]) { this.replaceChildren(...items, ...this.children) }
    remove() {
      this.isConnected = false
      if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(node => node !== this)
    }
    get parentElement(): Control | null { return this.parentNode ?? null }
    get firstElementChild(): Control | null { return this.children[0] ?? null }
    get nextElementSibling(): Control | null {
      const siblings = this.parentNode?.children ?? []
      return siblings[siblings.indexOf(this) + 1] ?? null
    }
    get previousElementSibling(): Control | null {
      const siblings = this.parentNode?.children ?? []
      return siblings[siblings.indexOf(this) - 1] ?? null
    }
    insertBefore(node: Control, before: Control | null) {
      const items = node.nodeName === '#FRAGMENT' ? node.children : [node]
      if (node.parentNode && node.nodeName !== '#FRAGMENT')
        node.parentNode.childNodes = node.parentNode.childNodes.filter(child => child !== node)
      const index = before ? this.childNodes.indexOf(before) : this.childNodes.length
      this.childNodes.splice(index, 0, ...items)
      for (const item of items) item.parentNode = this
    }
    focus() {
      doc.activeElement = this
      this.dispatchEvent(new Event('focus'))
    }
  }
  class Transfer {
    values = new Map<string, string>()
    getData(type: string) { return this.values.get(type) ?? '' }
    setData(type: string, value: string) { this.values.set(type, value) }
  }
  class Input extends Event {
    constructor(type: string, init: InputEventInit) {
      super(type, init)
      Object.assign(this, {inputType: init.inputType, data: init.data ?? null, dataTransfer: init.dataTransfer ?? null})
    }
    getTargetRanges() { return [] }
  }
  const selection = {
    rangeCount: 0,
    setBaseAndExtent(anchorNode: TextNode, anchorOffset: number, focusNode: TextNode, focusOffset: number) {
      Object.assign(this, {rangeCount: 1, anchorNode, anchorOffset, focusNode, focusOffset})
    },
    removeAllRanges() { this.rangeCount = 0 },
  }
  const doc = Object.assign(new EventTarget(), {
    body: new Control('body'),
    activeElement: new Control(),
    querySelector: () => new Control(),
    createElement: (tag: string) => new Control(tag),
    createDocumentFragment: () => new Control('#fragment'),
    // Give each caret position a distinct x coordinate above the dock.
    createRange() {
      let left = 0
      return {
        setStart(_node: Node, offset: number) { left = 12 + 8 * offset },
        getClientRects() { return [{top: 32, bottom: 52, left}] },
      }
    },
    getSelection: () => selection,
  })
  Object.assign(globalThis, {document: doc, Element: Control, HTMLElement: Control, Text: TextNode,
    InputEvent: Input, DataTransfer: Transfer})
  return {doc, Control}
}
