import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { connect as dial, createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createMemorySigner } from "@automerge/subduction"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { bytesToHex, waitForCondition } from "../../access/index.js"
import { MemoryStorageAdapter } from "../../storage/MemoryStorageAdapter.js"
import { HsyncClient } from "../index.js"

const defaultBin = join(homedir(), ".local", "bin", "subduction_cli")
const binary = process.env.SUBDUCTION_CLI ?? (existsSync(defaultBin) ? defaultBin : undefined)

const SmokeItem = Schema.Struct({
  title: Schema.String.pipe(Schema.annotate({ description: "Item title" })),
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as { port: number }
      server.close(() => resolve(address.port))
    })
  })
}

function accepting(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = dial(port, "127.0.0.1")
    socket.on("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.on("error", () => resolve(false))
  })
}

describe.skipIf(!binary)("HsyncClient through a live Subduction sync server", () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  it("enrolls a second device and syncs encrypted records exclusively via Subduction server", async () => {
    const port = await freePort()
    const dataDir = mkdtempSync(join(tmpdir(), "hsync-subduction-test-"))
    const seed = new Uint8Array(32).fill(42)
    const serverProc: ChildProcess = spawn(
      binary!,
      [
        "server",
        "--socket",
        `127.0.0.1:${port}`,
        "--data-dir",
        dataDir,
        "--key-seed",
        bytesToHex(seed),
        "--auth",
        "keyhive",
        "--longpoll=false",
      ],
      { stdio: "ignore" },
    )
    cleanups.push(() => {
      serverProc.kill()
      rmSync(dataDir, { recursive: true, force: true })
    })

    await waitForCondition(() => accepting(port), {
      timeoutMs: 10_000,
      intervalMs: 100,
      label: "subduction_cli listening",
    })

    const serverVerifyingKey = bytesToHex(createMemorySigner(seed).verifyingKey())
    const syncServer = {
      url: `ws://127.0.0.1:${port}`,
      verifyingKey: serverVerifyingKey,
    }

    const { client: dev1 } = await HsyncClient.bootstrap({
      storage: new MemoryStorageAdapter(),
      syncServer,
      syncIntervalMs: 150,
      personName: "Herb",
      deviceName: "Device1",
    })
    cleanups.push(() => dev1.close())
    await dev1.syncServerAdapter!.connected()

    const col1 = await dev1.defineCollection({
      appId: "watchlist",
      name: "items",
      audience: "family",
      schema: SmokeItem,
    })
    await col1.set("arrival", { title: "Arrival" })
    await dev1.sync()

    const { link } = await dev1.createDeviceLink()

    const { client: dev2 } = await HsyncClient.join({
      link,
      storage: new MemoryStorageAdapter(),
      syncIntervalMs: 150,
      deviceName: "Device2",
    })
    cleanups.push(() => dev2.close())
    await dev2.syncServerAdapter!.connected()

    // Immediately after join, the Registry already includes watchlist thanks to causal wait!
    expect(dev2.listApps().map(a => a.id)).toEqual(["watchlist"])

    const col2 = await dev2.openCollection("watchlist", "items")
    await waitForCondition(async () => (await col2.get("arrival"))?.title === "Arrival", {
      backends: [dev1.backend, dev2.backend],
      timeoutMs: 15_000,
      label: "dev2 receives arrival",
    })

    await col2.set("dune", { title: "Dune" })
    await waitForCondition(async () => (await col1.get("dune"))?.title === "Dune", {
      backends: [dev1.backend, dev2.backend],
      timeoutMs: 15_000,
      label: "dev1 receives dune",
    })
  }, 45_000)
})
