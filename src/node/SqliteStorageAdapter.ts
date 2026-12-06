import { chmodSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { SubductionStorageAdapterInterface } from "../upstream/index.js"

/** Persistent SQLite storage adapter for Node peers using built-in `node:sqlite`. */
export class SqliteStorageAdapter implements SubductionStorageAdapterInterface {
  readonly #db: DatabaseSync
  readonly #getStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #putStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #delStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #listAllStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #listRangeStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #loadAllStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #loadRangeStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #delAllStmt: ReturnType<DatabaseSync["prepare"]>
  readonly #delRangeStmt: ReturnType<DatabaseSync["prepare"]>
  #closed = false

  /** Open or create a SQLite database at `filePath` (or `:memory:` for tests). */
  constructor(
    /** Absolute path to the SQLite file, or `:memory:`. */
    filePath: string,
  ) {
    if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true })
    this.#db = new DatabaseSync(filePath)
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY NOT NULL,
        value BLOB NOT NULL
      ) WITHOUT ROWID;
    `)
    if (filePath !== ":memory:" && process.platform !== "win32") {
      try {
        chmodSync(filePath, 0o600)
      } catch {
        // Ignore if filesystem does not support POSIX permissions.
      }
    }
    this.#getStmt = this.#db.prepare("SELECT value FROM kv WHERE key = ?")
    this.#putStmt = this.#db.prepare(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    this.#delStmt = this.#db.prepare("DELETE FROM kv WHERE key = ?")
    this.#listAllStmt = this.#db.prepare("SELECT key FROM kv ORDER BY key ASC")
    this.#listRangeStmt = this.#db.prepare(
      "SELECT key FROM kv WHERE key >= ? AND key < ? ORDER BY key ASC",
    )
    this.#loadAllStmt = this.#db.prepare("SELECT key, value FROM kv ORDER BY key ASC")
    this.#loadRangeStmt = this.#db.prepare(
      "SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key ASC",
    )
    this.#delAllStmt = this.#db.prepare("DELETE FROM kv")
    this.#delRangeStmt = this.#db.prepare("DELETE FROM kv WHERE key >= ? AND key < ?")
  }

  /** Load multiple keys in input order; missing entries are undefined. */
  async loadMany(
    /** Keys to read. */
    keys: readonly string[],
  ): Promise<(Uint8Array | undefined)[]> {
    this.#ensureOpen()
    if (keys.length === 0) return []
    return this.#transaction(() =>
      keys.map(key => {
        const row = this.#getStmt.get(key) as { value: Uint8Array } | undefined
        return row ? new Uint8Array(row.value) : undefined
      }),
    )
  }

  /** Load all entries whose key begins with `prefix`, sorted by key. */
  async loadPrefix(
    /** Key prefix filter. */
    prefix: string,
  ): Promise<[key: string, data: Uint8Array][]> {
    this.#ensureOpen()
    const rows = (
      prefix === "" ? this.#loadAllStmt.all() : this.#loadRangeStmt.all(prefix, nextPrefix(prefix))
    ) as { key: string; value: Uint8Array }[]
    return rows.map(row => [row.key, new Uint8Array(row.value)])
  }

  /** List all keys beginning with `prefix`, sorted lexicographically. */
  async list(
    /** Key prefix filter. */
    prefix: string,
  ): Promise<string[]> {
    this.#ensureOpen()
    const rows = (
      prefix === "" ? this.#listAllStmt.all() : this.#listRangeStmt.all(prefix, nextPrefix(prefix))
    ) as { key: string }[]
    return rows.map(row => row.key)
  }

  /** Atomically write a batch of key/value entries. */
  async saveBatch(
    /** Key/value pairs to store. */
    entries: readonly [key: string, data: Uint8Array][],
  ): Promise<void> {
    this.#ensureOpen()
    if (entries.length === 0) return
    this.#transaction(() => {
      for (const [key, data] of entries) this.#putStmt.run(key, new Uint8Array(data))
    })
  }

  /** Atomically remove a batch of keys. */
  async removeBatch(
    /** Keys to delete. */
    keys: readonly string[],
  ): Promise<void> {
    this.#ensureOpen()
    if (keys.length === 0) return
    this.#transaction(() => {
      for (const key of keys) this.#delStmt.run(key)
    })
  }

  /** Atomically remove all keys beginning with `prefix` (all keys if empty). */
  async removeRange(
    /** Key prefix to remove. */
    prefix: string,
  ): Promise<void> {
    this.#ensureOpen()
    this.#transaction(() => {
      if (prefix === "") this.#delAllStmt.run()
      else this.#delRangeStmt.run(prefix, nextPrefix(prefix))
    })
  }

  /** Close the underlying SQLite database handle. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }

  #ensureOpen(): void {
    if (this.#closed) throw new Error("SqliteStorageAdapter is closed")
  }

  #transaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN")
    try {
      const result = fn()
      this.#db.exec("COMMIT")
      return result
    } catch (error) {
      this.#db.exec("ROLLBACK")
      throw error
    }
  }
}

/** Return the smallest string strictly greater than every string starting with `prefix`. */
function nextPrefix(prefix: string): string {
  const lastCode = prefix.charCodeAt(prefix.length - 1)
  return prefix.slice(0, -1) + String.fromCharCode(lastCode + 1)
}
