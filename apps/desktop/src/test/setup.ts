// jsdom lacks a few browser APIs the UI's libraries use.

import engines from '../ipc/generated/engines.json'
import { type EngineInfo, setEngines } from '../lib/engines'

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

if (typeof window !== 'undefined') {
  window.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView ??= () => {}
  Element.prototype.hasPointerCapture ??= () => false
  Element.prototype.releasePointerCapture ??= () => {}
  // jsdom has no canvas; the grid draws nothing and keeps working.
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
  // CodeMirror measures text with ranges, which jsdom does not lay out.
  Range.prototype.getClientRects ??= () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
}

// What the backend says about each engine, written by the Rust tests.
setEngines(engines as EngineInfo[])
