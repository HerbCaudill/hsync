import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { connect as dial, createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createMemorySigner } from "@automerge/subduction"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { bytesToHex, waitForCondition } from "../../access/index.js"
import { runCli } from "../../cli/runCli.js"
import { PeerClient } from "../../peer/index.js"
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

/** Wait until an inviting device knows the device it invited, and has retired the invitation. */
function waitUntilIntroduced(client: HsyncClient, inviteId: string) {
  return waitForCondition(() => client.registry.getPendingInvitation(inviteId) === undefined, {
    timeoutMs: 15_000,
    label: "new device to be introduced",
  })
}

/** Run an `hsync` command and return what it printed. */
async function run(args: string[]) {
  const output: string[] = []
  const errors: string[] = []
  const code = await runCli(args, {
    stdout: text => output.push(text),
    stderr: text => errors.push(text),
  })
  if (code !== 0) throw new Error(errors.join(""))
  return output.join("")
}

describe.skipIf(!binary)("HsyncClient through a live Subduction sync server", () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  /** Start a sync server that stops when the test ends. */
  async function startServer() {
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
    return {
      url: `ws://127.0.0.1:${port}`,
      verifyingKey: serverVerifyingKey,
    }
  }

  it("enrolls a second device and syncs encrypted records exclusively via Subduction server", async () => {
    const syncServer = await startServer()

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

  it("catches up on what a device missed while it was closed", async () => {
    const syncServer = await startServer()
    const { client: dev1 } = await HsyncClient.bootstrap({
      storage: new MemoryStorageAdapter(),
      syncServer,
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

    const storage = new MemoryStorageAdapter()
    const { link, inviteId } = await dev1.createDeviceLink()
    const { client: joined, identity } = await HsyncClient.join({ link, storage })
    await joined.openCollection("watchlist", "items")
    expect(await joined.catchUp()).toBe("up-to-date")
    await waitUntilIntroduced(dev1, inviteId)
    await joined.close()

    await col1.set("dune", { title: "Dune" })
    await dev1.sync()
    expect(await dev1.catchUp()).toBe("up-to-date")

    const dev2 = await HsyncClient.open({ identity, storage })
    cleanups.push(() => dev2.close())
    const col2 = await dev2.openCollection("watchlist", "items")
    expect(await dev2.catchUp()).toBe("up-to-date")
    expect(await col2.get("dune")).toEqual({ title: "Dune" })
  }, 45_000)

  it("keeps a device enrolled from the command line up to date", async () => {
    const syncServer = await startServer()
    const { client: dev1 } = await HsyncClient.bootstrap({
      storage: new MemoryStorageAdapter(),
      syncServer,
    })
    cleanups.push(() => dev1.close())
    await dev1.syncServerAdapter!.connected()
    const col1 = await dev1.defineCollection({
      appId: "watchlist",
      name: "items",
      audience: "family",
      schema: SmokeItem,
    })
    await dev1.sync()

    const dataDir = mkdtempSync(join(tmpdir(), "hsync-cli-join-"))
    cleanups.push(async () => {
      await new PeerClient({ dataDir }).stop()
      rmSync(dataDir, { recursive: true, force: true })
    })
    const { link, inviteId } = await dev1.createDeviceLink()
    await run(["join", link, "--data-dir", dataDir])
    await waitUntilIntroduced(dev1, inviteId)
    await run(["peer", "stop", "--data-dir", dataDir])

    await col1.set("dune", { title: "Dune" })
    await dev1.sync()

    const synced = await run(["sync", "watchlist", "items", "--data-dir", dataDir, "--json"])
    expect(JSON.parse(synced)).toEqual({ freshness: "up-to-date" })
    const entry = await run(["get", "watchlist", "items", "dune", "--data-dir", dataDir])
    expect(JSON.parse(entry)).toEqual({ title: "Dune" })
  }, 45_000)

  it("says when it can't reach the sync server", async () => {
    const serverKey = bytesToHex(createMemorySigner(new Uint8Array(32).fill(42)).verifyingKey())
    const { client } = await HsyncClient.bootstrap({
      storage: new MemoryStorageAdapter(),
      syncServer: { url: `ws://127.0.0.1:${await freePort()}`, verifyingKey: serverKey },
    })
    cleanups.push(() => client.close())
    expect(await client.catchUp({ timeoutMs: 300 })).toBe("unconfirmed")
  })
})
