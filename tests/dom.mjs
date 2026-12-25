import { Window } from 'happy-dom'

// DOMPurify binds to the window when imported. Node isolates each test file.
const page = new Window()
// DOMPurify captures Node.prototype.nodeName before parsing. Happy DOM
// implements it on subclasses and the base getter always returns ''.
// Supply the browser's names for the nodes in the sanitizer's tree walk.
const node = page.Node.prototype
if (!Reflect.get(node, 'nodeName', page.document.body)) {
  const names = {3:'#text', 8:'#comment', 9:'#document', 11:'#document-fragment'}
  Object.defineProperty(node, 'nodeName', {
    get() { return this.tagName ?? names[this.nodeType] ?? '' },
  })
}
for (const name of ['window','document','NodeFilter','Node','Element','HTMLElement','Text','HTMLInputElement','HTMLSelectElement',
  'InputEvent','KeyboardEvent','ClipboardEvent','DataTransfer','DOMParser','MutationObserver','ResizeObserver']) {
  Object.defineProperty(globalThis, name, {value: page[name], configurable: true, writable: true})
}
// Neither is a constructor, so both need their window.
for (const name of ['requestAnimationFrame','cancelAnimationFrame']) {
  Object.defineProperty(globalThis, name, {value: page[name].bind(page), configurable: true, writable: true})
}
