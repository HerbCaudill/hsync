import "@automerge/subduction"
import { initKeyhiveWasm } from "../upstream/index.js"

let initialized = false

/** Initialize the Subduction and Keyhive WASM modules once per process. */
export function initWasm(): void {
  if (initialized) return
  initKeyhiveWasm()
  initialized = true
}
