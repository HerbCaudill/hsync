import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { PeerClient } from "../../peer/index.js"
import { exportJsonSchema } from "../../schema/index.js"
import { runCli } from "../runCli.js"

const WatchItem = Schema.Struct({
  title: Schema.String.pipe(Schema.annotate({ description: "Movie or show title" })),
  year: Schema.optionalKey(Schema.Finite.pipe(Schema.annotate({ description: "Release year" }))),
  watched: Schema.Boolean.pipe(Schema.annotate({ description: "Whether it has been watched" })),
}).pipe(Schema.annotate({ title: "WatchItem", description: "A title on the watchlist" }))

function createIo() {
  let stdout = ""
  let stderr = ""
  return {
    io: {
      stdout: (text: string) => {
        stdout += text
      },
      stderr: (text: string) => {
        stderr += text
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  }
}

describe("hsync CLI and on-demand peer lifecycle", () => {
  const dataDirs: string[] = []

  afterEach(async () => {
    for (const dir of dataDirs.splice(0)) {
      await new PeerClient({ dataDir: dir }).stop().catch(() => {})
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function execCli(args: string[]) {
    const capture = createIo()
    const code = await runCli(args, capture.io)
    return { code, stdout: capture.getStdout(), stderr: capture.getStderr() }
  }

  it("initializes, starts peer on demand, registers schema, validates CRUD, and persists across restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hsync-cli-"))
    dataDirs.push(dir)

    // 1. Initialize identity
    const initRes = await execCli([
      "init",
      "--data-dir",
      dir,
      "--person",
      "Herb",
      "--device",
      "Mac",
      "--json",
    ])
    expect(initRes.code).toBe(0)
    const initJson = JSON.parse(initRes.stdout)
    expect(initJson.identity.personName).toBe("Herb")
    expect(initJson.identity.registryUrl).toMatch(/^automerge:/)

    // 2. Peer is not running yet
    const statusBefore = await execCli(["peer", "status", "--data-dir", dir, "--json"])
    expect(statusBefore.code).toBe(0)
    expect(JSON.parse(statusBefore.stdout).running).toBe(false)

    // 3. Register a collection — automatically starts the background peer on demand!
    const schemaFile = join(dir, "watch-item.schema.json")
    writeFileSync(schemaFile, JSON.stringify(exportJsonSchema(WatchItem), null, 2))

    const regRes = await execCli([
      "register",
      "watchlist",
      "items",
      "--schema",
      schemaFile,
      "--audience",
      "family",
      "--app-name",
      "Watchlist",
      "--description",
      "Shared movies and shows",
      "--data-dir",
      dir,
      "--json",
    ])
    expect(regRes.code).toBe(0)
    expect(JSON.parse(regRes.stdout).audience).toBe("family")

    // 4. Peer is now running
    const statusRunning = await execCli(["peer", "status", "--data-dir", dir, "--json"])
    expect(JSON.parse(statusRunning.stdout).running).toBe(true)

    // 5. Inspect apps and schema
    const appsRes = await execCli(["apps", "--data-dir", dir, "--json"])
    expect(appsRes.code).toBe(0)
    expect(JSON.parse(appsRes.stdout)).toHaveLength(1)

    const schemaRes = await execCli(["schema", "watchlist", "items", "--data-dir", dir])
    expect(schemaRes.code).toBe(0)
    expect(JSON.parse(schemaRes.stdout).properties.title.description).toBe("Movie or show title")

    // 6. Invalid write is rejected against the registered JSON Schema
    const badRes = await execCli([
      "create",
      "watchlist",
      "items",
      JSON.stringify({ year: 2024 }),
      "--data-dir",
      dir,
    ])
    expect(badRes.code).toBe(1)
    expect(badRes.stderr).toContain("title")

    // 7. Valid create, patch, query with --where, get, and invite links
    const createRes = await execCli([
      "create",
      "watchlist",
      "items",
      JSON.stringify({ title: "Arrival", year: 2016, watched: false }),
      "--id",
      "arrival",
      "--data-dir",
      dir,
      "--json",
    ])
    expect(createRes.code).toBe(0)

    const patchRes = await execCli([
      "patch",
      "watchlist",
      "items",
      "arrival",
      JSON.stringify({ watched: true }),
      "--data-dir",
      dir,
      "--json",
    ])
    expect(patchRes.code).toBe(0)
    expect(JSON.parse(patchRes.stdout).data.watched).toBe(true)

    const listRes = await execCli([
      "list",
      "watchlist",
      "items",
      "--where",
      "watched=true",
      "--data-dir",
      dir,
      "--json",
    ])
    expect(listRes.code).toBe(0)
    expect(JSON.parse(listRes.stdout)).toHaveLength(1)

    const inviteRes = await execCli(["invite", "device", "--data-dir", dir, "--json"])
    expect(inviteRes.code).toBe(0)
    expect(JSON.parse(inviteRes.stdout).link).toMatch(/^hsync:\/\/join#hsync=/)

    // 8. Stop the peer, then query again — peer auto-restarts and SQLite preserves all data!
    const stopRes = await execCli(["peer", "stop", "--data-dir", dir, "--json"])
    expect(stopRes.code).toBe(0)
    expect(JSON.parse(stopRes.stdout).stopped).toBe(true)

    const getAfterRestart = await execCli([
      "get",
      "watchlist",
      "items",
      "arrival",
      "--data-dir",
      dir,
      "--json",
    ])
    expect(getAfterRestart.code).toBe(0)
    expect(JSON.parse(getAfterRestart.stdout).data).toEqual({
      title: "Arrival",
      year: 2016,
      watched: true,
    })

    // 9. Delete record
    const delRes = await execCli([
      "delete",
      "watchlist",
      "items",
      "arrival",
      "--data-dir",
      dir,
      "--json",
    ])
    expect(delRes.code).toBe(0)
    expect(JSON.parse(delRes.stdout).deleted).toBe(true)
  }, 45_000)
})
