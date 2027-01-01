import { readFileSync } from "node:fs"
import type { Audience, SyncServerConfig } from "../access/types.js"
import { HsyncClient } from "../client/HsyncClient.js"
import type { CatchUpResult } from "../client/types.js"
import type { CollectionEntry } from "../collection/types.js"
import { SqliteStorageAdapter } from "../node/SqliteStorageAdapter.js"
import {
  PeerClient,
  PeerServer,
  loadIdentityConfig,
  resolvePeerPaths,
  saveIdentityConfig,
  type PeerStatus,
} from "../peer/index.js"
import type { AppRegistration, CollectionStorageMode } from "../registry/types.js"
import type { JsonSchemaObject } from "../schema/exportJsonSchema.js"
import { formatApps, formatEntries, formatStatus } from "./format.js"

/** IO streams injected into `runCli` (defaults to process stdout/stderr). */
export interface CliIo {
  /** Write standard output text. */
  stdout: (text: string) => void
  /** Write error text. */
  stderr: (text: string) => void
  /** Read stdin when a command expects JSON input and none was passed inline. */
  readStdin?: () => Promise<string>
}

const HELP_TEXT = `hsync — local-first encrypted sync CLI

Usage:
  hsync init [--server <ws-url>] [--server-key <key>] [--service-name <name>]
             [--person <name>] [--device <name>] [--data-dir <dir>] [--json]
  hsync join <link> [--device <name>] [--person <name>]
             [--server <ws-url>] [--server-key <key>] [--data-dir <dir>] [--json]
  hsync invite device [--base-url <url>] [--json]
  hsync invite person [--name <name>] [--base-url <url>] [--json]
  hsync status [--json]
  hsync sync [<app> <collection>] [--json]
  hsync peer start [--foreground] [--data-dir <dir>]
  hsync peer stop [--data-dir <dir>]
  hsync peer status [--json]

Data & Registry:
  hsync apps [--json]
  hsync schema <app> [collection]
  hsync register <app> <collection> --schema <file|-> --audience <private|family>
                 [--storage inline|split] [--app-name <name>] [--description <text>] [--json]
  hsync list <app> <collection> [--where key=val ...] [--limit N] [--offset N] [--json]
  hsync get <app> <collection> <id> [--json]
  hsync create <app> <collection> [<json> | --file <path>] [--id <id>] [--json]
  hsync set <app> <collection> <id> [<json> | --file <path>] [--json]
  hsync patch <app> <collection> <id> [<json> | --file <path>] [--json]
  hsync delete <app> <collection> <id> [--json]

Global options:
  --data-dir <dir>   Override data directory (default: $HSYNC_DIR or ~/.hsync)
  --json             Print machine-readable JSON output
  -h, --help         Show this help
`

/** What `hsync sync` says about each outcome. */
const SYNC_MESSAGES: Record<CatchUpResult, string> = {
  "up-to-date": "Up to date with the sync server.",
  unconfirmed: "Couldn't confirm this copy is up to date. It may be offline.",
  "local-only": "No sync server is configured.",
}

/** Execute an `hsync` CLI invocation and return a POSIX exit code. */
export async function runCli(
  /** Argument vector (excluding node and script path, i.e. `process.argv.slice(2)`). */
  argv: string[],
  /** Optional IO streams for testing. */
  io: CliIo = defaultIo(),
): Promise<number> {
  try {
    const parsed = parseArgs(argv)
    if (parsed.flags.help === true || parsed.flags.h === true || parsed.positionals.length === 0) {
      io.stdout(HELP_TEXT)
      return 0
    }

    const dataDir = getStringFlag(parsed.flags, "data-dir")
    const asJson = parsed.flags.json === true
    const [command, ...rest] = parsed.positionals

    switch (command) {
      case "init": {
        const paths = resolvePeerPaths(dataDir)
        if (loadIdentityConfig(paths)) {
          throw new Error(`An identity already exists in ${paths.dataDir}`)
        }
        const syncServer = parseSyncServerFlags(parsed.flags)
        const storage = new SqliteStorageAdapter(paths.storagePath)
        try {
          const { client, identity } = await HsyncClient.bootstrap({
            storage,
            syncServer,
            personName: getStringFlag(parsed.flags, "person"),
            deviceName: getStringFlag(parsed.flags, "device"),
          })
          const deviceId = client.deviceId
          saveIdentityConfig(paths, identity)
          await client.close()
          if (asJson) {
            io.stdout(
              `${JSON.stringify({ dataDir: paths.dataDir, deviceId, identity }, null, 2)}\n`,
            )
          } else {
            io.stdout(
              `Initialized hsync device ${deviceId}\n` +
                `Personal group: ${identity.personalGroupId}\n` +
                `Family group:   ${identity.familyGroupId}\n` +
                `Registry:       ${identity.registryUrl}\n`,
            )
          }
          return 0
        } finally {
          storage.close()
        }
      }

      case "join": {
        const link = rest[0]
        if (!link) throw new Error("Usage: hsync join <link>")
        const paths = resolvePeerPaths(dataDir)
        if (loadIdentityConfig(paths)) {
          throw new Error(`An identity already exists in ${paths.dataDir}`)
        }
        const syncServer = parseSyncServerFlags(parsed.flags)
        const storage = new SqliteStorageAdapter(paths.storagePath)
        try {
          const { client, identity } = await HsyncClient.join({
            link,
            storage,
            syncServer,
            deviceName: getStringFlag(parsed.flags, "device"),
            personName: getStringFlag(parsed.flags, "person"),
          })
          const deviceId = client.deviceId
          saveIdentityConfig(paths, identity)
          await client.close()
          storage.close()
          // Other devices can't encrypt anything for this one until they've heard about it, which
          // takes a few seconds, so leave the peer running to finish introducing it.
          await new PeerClient({ dataDir }).ensureRunning()
          if (asJson) {
            io.stdout(
              `${JSON.stringify({ dataDir: paths.dataDir, deviceId, identity }, null, 2)}\n`,
            )
          } else {
            io.stdout(
              `Enrolled hsync device ${deviceId}\n` +
                `Personal group: ${identity.personalGroupId}\n` +
                `Family group:   ${identity.familyGroupId}\n` +
                `Registry:       ${identity.registryUrl}\n`,
            )
          }
          return 0
        } finally {
          storage.close()
        }
      }

      case "peer": {
        const sub = rest[0]
        const peerClient = new PeerClient({ dataDir })
        if (sub === "start") {
          if (parsed.flags.foreground === true) {
            const server = await PeerServer.start({
              dataDir,
              onStopRequested: () => {
                process.exit(0)
              },
            })
            const shutdown = () => {
              void server.close().finally(() => process.exit(0))
            }
            process.once("SIGINT", shutdown)
            process.once("SIGTERM", shutdown)
            // Keep running until stopped via RPC or signal.
            await new Promise(() => {})
            return 0
          }
          const info = await peerClient.ensureRunning()
          if (asJson) io.stdout(`${JSON.stringify(info, null, 2)}\n`)
          else io.stdout(`Peer running (pid ${info.pid}, port ${info.port})\n`)
          return 0
        }
        if (sub === "stop") {
          const stopped = await peerClient.stop()
          if (asJson) io.stdout(`${JSON.stringify({ stopped }, null, 2)}\n`)
          else io.stdout(stopped ? "Peer stopped.\n" : "Peer was not running.\n")
          return 0
        }
        if (sub === "status") {
          const status = await peerClient.statusWithoutStarting()
          const identity = status.identity ?? loadIdentityConfig(peerClient.paths)
          const enriched: PeerStatus = { ...status, ...(identity ? { identity } : {}) }
          if (asJson) io.stdout(`${JSON.stringify(enriched, null, 2)}\n`)
          else io.stdout(`${formatStatus(enriched)}\n`)
          return 0
        }
        throw new Error("Usage: hsync peer <start|stop|status>")
      }

      case "status": {
        const peerClient = new PeerClient({ dataDir })
        const identity = loadIdentityConfig(peerClient.paths)
        const status = identity
          ? await peerClient.call<PeerStatus>("status")
          : await peerClient.statusWithoutStarting()
        if (asJson) io.stdout(`${JSON.stringify(status, null, 2)}\n`)
        else io.stdout(`${formatStatus(status)}\n`)
        return 0
      }

      case "sync": {
        const peerClient = new PeerClient({ dataDir })
        const [appId, collection] = rest
        if (appId && !collection) throw new Error("Usage: hsync sync [<app> <collection>]")
        const result = await peerClient.call<{ freshness: CatchUpResult }>(
          "sync",
          appId ? { appId, collection } : {},
        )
        if (asJson) io.stdout(`${JSON.stringify(result, null, 2)}\n`)
        else io.stdout(`${SYNC_MESSAGES[result.freshness]}\n`)
        return 0
      }

      case "invite": {
        const kind = rest[0]
        const peerClient = new PeerClient({ dataDir })
        const baseUrl = getStringFlag(parsed.flags, "base-url")
        if (kind === "device") {
          const result = await peerClient.call<{ link: string; inviteId: string }>(
            "invite.device",
            { baseUrl },
          )
          if (asJson) io.stdout(`${JSON.stringify(result, null, 2)}\n`)
          else io.stdout(`${result.link}\n`)
          return 0
        }
        if (kind === "person") {
          const personName = getStringFlag(parsed.flags, "name")
          const result = await peerClient.call<{ link: string; inviteId: string }>(
            "invite.person",
            { personName, baseUrl },
          )
          if (asJson) io.stdout(`${JSON.stringify(result, null, 2)}\n`)
          else io.stdout(`${result.link}\n`)
          return 0
        }
        throw new Error("Usage: hsync invite <device|person>")
      }

      case "apps": {
        const peerClient = new PeerClient({ dataDir })
        const apps = await peerClient.call<AppRegistration[]>("apps.list")
        if (asJson) io.stdout(`${JSON.stringify(apps, null, 2)}\n`)
        else io.stdout(`${formatApps(apps)}\n`)
        return 0
      }

      case "schema": {
        const [appId, collectionName] = rest
        if (!appId) throw new Error("Usage: hsync schema <app> [collection]")
        const peerClient = new PeerClient({ dataDir })
        const schema = await peerClient.call("schema.get", { appId, collectionName })
        io.stdout(`${JSON.stringify(schema, null, 2)}\n`)
        return 0
      }

      case "register": {
        const [appId, collectionName] = rest
        if (!appId || !collectionName) {
          throw new Error(
            "Usage: hsync register <app> <collection> --schema <file|-> --audience <private|family>",
          )
        }
        const schemaPath = getStringFlag(parsed.flags, "schema")
        if (!schemaPath) throw new Error("--schema <file|-> is required")
        const audience = getStringFlag(parsed.flags, "audience") as Audience | undefined
        if (audience !== "private" && audience !== "family") {
          throw new Error('--audience must be "private" or "family"')
        }
        const storage = (getStringFlag(parsed.flags, "storage") ??
          "inline") as CollectionStorageMode
        const schemaText =
          schemaPath === "-" ? await readStdinText(io) : readFileSync(schemaPath, "utf8")
        const schema = JSON.parse(schemaText) as JsonSchemaObject

        const peerClient = new PeerClient({ dataDir })
        const metadata = await peerClient.call("collection.register", {
          appId,
          appName: getStringFlag(parsed.flags, "app-name"),
          appDescription: getStringFlag(parsed.flags, "app-description"),
          name: collectionName,
          description: getStringFlag(parsed.flags, "description"),
          audience,
          storage,
          schema,
        })
        if (asJson) io.stdout(`${JSON.stringify(metadata, null, 2)}\n`)
        else io.stdout(`Registered ${appId}.${collectionName} (${audience}, ${storage})\n`)
        return 0
      }

      case "list": {
        const [appId, collection] = rest
        if (!appId || !collection) throw new Error("Usage: hsync list <app> <collection>")
        const where = parseWhereFlags(parsed.multiFlags.where ?? [])
        const limit = parseOptionalInt(getStringFlag(parsed.flags, "limit"), "limit")
        const offset = parseOptionalInt(getStringFlag(parsed.flags, "offset"), "offset")
        const peerClient = new PeerClient({ dataDir })
        const entries = await peerClient.call<CollectionEntry[]>("records.list", {
          appId,
          collection,
          ...(Object.keys(where).length > 0 ? { where } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(offset !== undefined ? { offset } : {}),
        })
        if (asJson) io.stdout(`${JSON.stringify(entries, null, 2)}\n`)
        else io.stdout(`${formatEntries(entries)}\n`)
        return 0
      }

      case "get": {
        const [appId, collection, id] = rest
        if (!appId || !collection || !id) {
          throw new Error("Usage: hsync get <app> <collection> <id>")
        }
        const peerClient = new PeerClient({ dataDir })
        const entry = await peerClient.call<CollectionEntry>("records.get", {
          appId,
          collection,
          id,
        })
        io.stdout(`${JSON.stringify(asJson ? entry : entry.data, null, 2)}\n`)
        return 0
      }

      case "create": {
        const [appId, collection, inlineJson] = rest
        if (!appId || !collection) {
          throw new Error("Usage: hsync create <app> <collection> [<json> | --file <path>]")
        }
        const data = await readJsonPayload(inlineJson, getStringFlag(parsed.flags, "file"), io)
        const id = getStringFlag(parsed.flags, "id")
        const peerClient = new PeerClient({ dataDir })
        const entry = await peerClient.call<CollectionEntry>("records.create", {
          appId,
          collection,
          data,
          ...(id ? { id } : {}),
        })
        if (asJson) io.stdout(`${JSON.stringify(entry, null, 2)}\n`)
        else io.stdout(`Created ${entry.id}\n`)
        return 0
      }

      case "set": {
        const [appId, collection, id, inlineJson] = rest
        if (!appId || !collection || !id) {
          throw new Error("Usage: hsync set <app> <collection> <id> [<json> | --file <path>]")
        }
        const data = await readJsonPayload(inlineJson, getStringFlag(parsed.flags, "file"), io)
        const peerClient = new PeerClient({ dataDir })
        const entry = await peerClient.call<CollectionEntry>("records.set", {
          appId,
          collection,
          id,
          data,
        })
        if (asJson) io.stdout(`${JSON.stringify(entry, null, 2)}\n`)
        else io.stdout(`Saved ${entry.id}\n`)
        return 0
      }

      case "patch": {
        const [appId, collection, id, inlineJson] = rest
        if (!appId || !collection || !id) {
          throw new Error("Usage: hsync patch <app> <collection> <id> [<json> | --file <path>]")
        }
        const data = await readJsonPayload(inlineJson, getStringFlag(parsed.flags, "file"), io)
        const peerClient = new PeerClient({ dataDir })
        const entry = await peerClient.call<CollectionEntry>("records.patch", {
          appId,
          collection,
          id,
          data,
        })
        if (asJson) io.stdout(`${JSON.stringify(entry, null, 2)}\n`)
        else io.stdout(`Updated ${entry.id}\n`)
        return 0
      }

      case "delete": {
        const [appId, collection, id] = rest
        if (!appId || !collection || !id) {
          throw new Error("Usage: hsync delete <app> <collection> <id>")
        }
        const peerClient = new PeerClient({ dataDir })
        const result = await peerClient.call<{ id: string; deleted: boolean }>("records.delete", {
          appId,
          collection,
          id,
        })
        if (asJson) io.stdout(`${JSON.stringify(result, null, 2)}\n`)
        else io.stdout(result.deleted ? `Deleted ${id}\n` : `Record "${id}" not found.\n`)
        return 0
      }

      default:
        throw new Error(`Unknown command "${command}". Run "hsync --help" for usage.`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    io.stderr(`Error: ${message}\n`)
    return 1
  }
}

interface ParsedArgs {
  positionals: string[]
  flags: Record<string, string | boolean>
  multiFlags: Record<string, string[]>
}

const VALUE_FLAGS = new Set([
  "data-dir",
  "server",
  "server-key",
  "service-name",
  "person",
  "device",
  "name",
  "base-url",
  "schema",
  "audience",
  "storage",
  "app-name",
  "app-description",
  "description",
  "where",
  "limit",
  "offset",
  "file",
  "id",
])

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = []
  const flags: Record<string, string | boolean> = {}
  const multiFlags: Record<string, string[]> = {}

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=")
      if (eq >= 0) {
        const name = arg.slice(2, eq)
        const value = arg.slice(eq + 1)
        flags[name] = value
        ;(multiFlags[name] ??= []).push(value)
      } else {
        const name = arg.slice(2)
        if (VALUE_FLAGS.has(name)) {
          const next = argv[i + 1]
          if (next === undefined) throw new Error(`Flag "--${name}" requires a value`)
          i++
          flags[name] = next
          ;(multiFlags[name] ??= []).push(next)
        } else {
          flags[name] = true
        }
      }
      continue
    }
    if (arg === "-h") {
      flags.h = true
      continue
    }
    positionals.push(arg)
  }

  return { positionals, flags, multiFlags }
}

function getStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name]
  return typeof value === "string" ? value : undefined
}

function parseSyncServerFlags(
  flags: Record<string, string | boolean>,
): SyncServerConfig | undefined {
  const url = getStringFlag(flags, "server")
  if (!url) return undefined
  const verifyingKey = getStringFlag(flags, "server-key")
  const serviceName = getStringFlag(flags, "service-name")
  return {
    url,
    ...(verifyingKey ? { verifyingKey } : {}),
    ...(serviceName ? { serviceName } : {}),
  }
}

function parseWhereFlags(rawList: string[]): Record<string, unknown> {
  const where: Record<string, unknown> = {}
  for (const item of rawList) {
    const eq = item.indexOf("=")
    if (eq <= 0) throw new Error(`Invalid --where expression "${item}": expected key=value`)
    const key = item.slice(0, eq)
    const rawValue = item.slice(eq + 1)
    where[key] = parseScalar(rawValue)
  }
  return where
}

function parseScalar(raw: string): unknown {
  if (raw === "true") return true
  if (raw === "false") return false
  if (raw === "null") return null
  if (raw !== "" && !Number.isNaN(Number(raw))) return Number(raw)
  return raw
}

function parseOptionalInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined
  const n = Number.parseInt(raw, 10)
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} must be a non-negative integer`)
  return n
}

async function readJsonPayload(
  inlineJson: string | undefined,
  filePath: string | undefined,
  io: CliIo,
): Promise<Record<string, unknown>> {
  let text: string
  if (filePath) {
    text = filePath === "-" ? await readStdinText(io) : readFileSync(filePath, "utf8")
  } else if (inlineJson !== undefined) {
    text = inlineJson === "-" ? await readStdinText(io) : inlineJson
  } else {
    text = await readStdinText(io)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error("Failed to parse record JSON", { cause: error })
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Record JSON must be a JSON object")
  }
  return parsed as Record<string, unknown>
}

async function readStdinText(io: CliIo): Promise<string> {
  if (io.readStdin) return io.readStdin()
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString("utf8")
}

function defaultIo(): CliIo {
  return {
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
  }
}
