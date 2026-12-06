import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { SqliteStorageAdapter } from "../SqliteStorageAdapter.js"

describe("SqliteStorageAdapter", () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("stores, loads, lists, prefixes, and removes entries atomically", async () => {
    const adapter = new SqliteStorageAdapter(":memory:")
    try {
      await adapter.saveBatch([
        ["b/2", new Uint8Array([2])],
        ["a/2", new Uint8Array([12])],
        ["a/1", new Uint8Array([11])],
      ])

      expect(await adapter.list("")).toEqual(["a/1", "a/2", "b/2"])
      expect(await adapter.list("a/")).toEqual(["a/1", "a/2"])

      const loaded = await adapter.loadMany(["a/1", "missing", "b/2"])
      expect(loaded).toEqual([new Uint8Array([11]), undefined, new Uint8Array([2])])

      const prefixed = await adapter.loadPrefix("a/")
      expect(prefixed).toEqual([
        ["a/1", new Uint8Array([11])],
        ["a/2", new Uint8Array([12])],
      ])

      await adapter.removeBatch(["a/1", "nonexistent"])
      expect(await adapter.list("a/")).toEqual(["a/2"])

      await adapter.removeRange("a/")
      expect(await adapter.list("")).toEqual(["b/2"])

      await adapter.removeRange("")
      expect(await adapter.list("")).toEqual([])
    } finally {
      adapter.close()
    }
  })

  it("persists data to disk across reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hsync-sqlite-"))
    dirs.push(dir)
    const dbPath = join(dir, "storage.sqlite")

    const first = new SqliteStorageAdapter(dbPath)
    await first.saveBatch([["keyhive/test", new Uint8Array([1, 2, 3, 4])]])
    first.close()

    const second = new SqliteStorageAdapter(dbPath)
    try {
      const [bytes] = await second.loadMany(["keyhive/test"])
      expect(bytes).toEqual(new Uint8Array([1, 2, 3, 4]))
    } finally {
      second.close()
    }
  })
})
