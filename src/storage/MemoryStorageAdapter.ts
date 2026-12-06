import type { SubductionStorageAdapterInterface } from "../upstream/index.js"

/** In-memory key/value storage adapter for tests and ephemeral instances. */
export class MemoryStorageAdapter implements SubductionStorageAdapterInterface {
  readonly #data = new Map<string, Uint8Array>()

  /** Load multiple keys in input order; missing entries are undefined. */
  async loadMany(
    /** Keys to read. */
    keys: readonly string[],
  ): Promise<(Uint8Array | undefined)[]> {
    return keys.map(key => {
      const value = this.#data.get(key)
      return value ? new Uint8Array(value) : undefined
    })
  }

  /** Load all entries whose key begins with `prefix`, sorted by key. */
  async loadPrefix(
    /** Key prefix filter. */
    prefix: string,
  ): Promise<[key: string, data: Uint8Array][]> {
    const keys = await this.list(prefix)
    return keys.map(key => [key, new Uint8Array(this.#data.get(key)!)])
  }

  /** List all keys beginning with `prefix`, sorted lexicographically. */
  async list(
    /** Key prefix filter. */
    prefix: string,
  ): Promise<string[]> {
    const keys: string[] = []
    for (const key of this.#data.keys()) {
      if (key.startsWith(prefix)) keys.push(key)
    }
    keys.sort()
    return keys
  }

  /** Atomically write a batch of key/value entries. */
  async saveBatch(
    /** Key/value pairs to store. */
    entries: readonly [key: string, data: Uint8Array][],
  ): Promise<void> {
    for (const [key, data] of entries) this.#data.set(key, new Uint8Array(data))
  }

  /** Atomically remove a batch of keys. */
  async removeBatch(
    /** Keys to delete. */
    keys: readonly string[],
  ): Promise<void> {
    for (const key of keys) this.#data.delete(key)
  }

  /** Atomically remove all keys beginning with `prefix` (all keys if empty). */
  async removeRange(
    /** Key prefix to remove. */
    prefix: string,
  ): Promise<void> {
    if (prefix === "") {
      this.#data.clear()
      return
    }
    for (const key of this.#data.keys()) {
      if (key.startsWith(prefix)) this.#data.delete(key)
    }
  }
}
