import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { Audience } from "../access/types.js"
import { HsyncClient } from "../client/HsyncClient.js"
import type { CatchUpResult } from "../client/types.js"
import type { QueryOptions } from "../collection/types.js"
import { SqliteStorageAdapter } from "../node/SqliteStorageAdapter.js"
import type { CollectionStorageMode } from "../registry/types.js"
import { RecordValidationError, type JsonSchemaObject } from "../schema/index.js"
import {
  loadIdentityConfig,
  removePeerInfo,
  resolvePeerPaths,
  savePeerInfo,
} from "./configStore.js"
import type { PeerPaths, PeerRpcRequest, PeerRpcResponse, PeerRuntimeInfo } from "./types.js"

/** Options for starting a local `PeerServer`. */
export interface PeerServerOptions {
  /** Optional explicit data directory override. */
  dataDir?: string
  /** Optional explicit TCP port (defaults to 0 = OS-assigned ephemeral loopback port). */
  port?: number
  /** Optional Keyhive sync interval override in ms. */
  syncIntervalMs?: number | null
  /** Optional ready timeout override in ms. */
  readyTimeoutMs?: number
  /** Optional callback invoked when `peer.stop` is called over RPC. */
  onStopRequested?: () => void
}

/** Long-running local Node peer process that keeps sync live and serves the `hsync` CLI. */
export class PeerServer {
  /** Resolved data directory paths. */
  readonly paths: PeerPaths
  /** Live HsyncClient owned by this peer. */
  readonly client: HsyncClient
  /** Live peer runtime metadata (pid, port, token). */
  readonly info: PeerRuntimeInfo

  readonly #storage: SqliteStorageAdapter
  readonly #httpServer: Server
  readonly #onStopRequested?: () => void
  #closed = false

  private constructor(params: {
    paths: PeerPaths
    client: HsyncClient
    storage: SqliteStorageAdapter
    httpServer: Server
    info: PeerRuntimeInfo
    onStopRequested?: () => void
  }) {
    this.paths = params.paths
    this.client = params.client
    this.#storage = params.storage
    this.#httpServer = params.httpServer
    this.info = params.info
    this.#onStopRequested = params.onStopRequested
  }

  /** Open persisted identity + SQLite storage, connect sync, and start the local RPC server. */
  static async start(
    /** Peer startup options. */
    options: PeerServerOptions = {},
  ): Promise<PeerServer> {
    const paths = resolvePeerPaths(options.dataDir)
    const identity = loadIdentityConfig(paths)
    if (!identity) {
      throw new Error(
        `No hsync identity found in ${paths.dataDir}. Run "hsync init" or "hsync join <link>" first.`,
      )
    }

    const storage = new SqliteStorageAdapter(paths.storagePath)
    let client: HsyncClient | undefined
    try {
      client = await HsyncClient.open({
        identity,
        storage,
        syncIntervalMs: options.syncIntervalMs,
        readyTimeoutMs: options.readyTimeoutMs,
      })

      const token = randomBytes(24).toString("base64url")
      let peerInstance: PeerServer | undefined

      const httpServer = createServer((req, res) => {
        if (!peerInstance) {
          sendJson(res, 503, { ok: false, error: "Peer is still starting" })
          return
        }
        void peerInstance.#handleHttp(req, res)
      })

      const port = await new Promise<number>((resolve, reject) => {
        httpServer.once("error", reject)
        httpServer.listen(options.port ?? 0, "127.0.0.1", () => {
          httpServer.off("error", reject)
          const addr = httpServer.address()
          if (!addr || typeof addr === "string") {
            reject(new Error("Failed to resolve PeerServer TCP address"))
            return
          }
          resolve(addr.port)
        })
      })

      const info: PeerRuntimeInfo = {
        pid: process.pid,
        port,
        token,
        startedAt: new Date().toISOString(),
      }
      peerInstance = new PeerServer({
        paths,
        client,
        storage,
        httpServer,
        info,
        onStopRequested: options.onStopRequested,
      })
      savePeerInfo(paths, info)
      return peerInstance
    } catch (error) {
      if (client) await client.close().catch(() => {})
      storage.close()
      throw error
    }
  }

  /** Gracefully flush sync state, close HTTP + SQLite, and clean up `peer.json`. */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    removePeerInfo(this.paths)
    await new Promise<void>(resolve => {
      this.#httpServer.close(() => resolve())
    })
    await this.client.close()
    this.#storage.close()
  }

  async #handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const authHeader = req.headers.authorization
    if (authHeader !== `Bearer ${this.info.token}`) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" })
      return
    }

    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, {
        ok: true,
        result: {
          pid: this.info.pid,
          port: this.info.port,
          startedAt: this.info.startedAt,
          deviceId: this.client.deviceId,
        },
      })
      return
    }

    if (req.method === "POST" && req.url === "/rpc") {
      try {
        const body = await readJsonBody<PeerRpcRequest>(req)
        const result = await this.#dispatch(body.method, body.params ?? {})
        sendJson(res, 200, { ok: true, result })
      } catch (error) {
        const isValidation = error instanceof RecordValidationError
        const message = error instanceof Error ? error.message : String(error)
        const response: PeerRpcResponse = {
          ok: false,
          error: message,
          ...(isValidation ? { code: "VALIDATION_ERROR" } : {}),
        }
        sendJson(res, isValidation ? 422 : 400, response)
      }
      return
    }

    sendJson(res, 404, { ok: false, error: "Not found" })
  }

  /** Sync, and wait to catch up with the sync server, including on one collection if it's named. */
  async #sync(params: Record<string, unknown>): Promise<CatchUpResult> {
    await this.client.sync()
    const timeoutMs = typeof params.timeoutMs === "number" ? params.timeoutMs : undefined
    const freshness = await this.client.catchUp({ timeoutMs })
    if (freshness === "unconfirmed" || params.appId === undefined) return freshness
    await this.client.openCollection(
      expectStr(params.appId, "appId"),
      expectStr(params.collection, "collection"),
    )
    return this.client.catchUp({ timeoutMs })
  }

  async #dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "status":
        return {
          running: true,
          pid: this.info.pid,
          port: this.info.port,
          startedAt: this.info.startedAt,
          dataDir: this.paths.dataDir,
          deviceId: this.client.deviceId,
          identity: this.client.identity,
          syncServerStatus: this.client.syncServerAdapter?.status,
        }

      case "sync":
        return { freshness: await this.#sync(params) }

      case "apps.list":
        return this.client.listApps()

      case "schema.get": {
        const appId = expectStr(params.appId, "appId")
        const collectionName =
          typeof params.collectionName === "string" ? params.collectionName : undefined
        const schema = this.client.getSchema(appId, collectionName)
        if (!schema) {
          throw new Error(
            collectionName
              ? `Schema not found for "${appId}.${collectionName}"`
              : `App "${appId}" not found in Registry`,
          )
        }
        return schema
      }

      case "collection.register": {
        const appId = expectStr(params.appId, "appId")
        const name = expectStr(params.name, "name")
        const audience = expectAudience(params.audience)
        const storage = expectStorageMode(params.storage)
        const schema = expectObject(params.schema, "schema") as JsonSchemaObject
        const col = await this.client.defineCollection({
          appId,
          appName: typeof params.appName === "string" ? params.appName : undefined,
          appDescription:
            typeof params.appDescription === "string" ? params.appDescription : undefined,
          name,
          description: typeof params.description === "string" ? params.description : undefined,
          audience,
          storage,
          schema,
          allowBreakingSchemaChange: params.allowBreakingSchemaChange === true,
        })
        await this.client.sync()
        return col.metadata
      }

      case "records.list": {
        const col = await this.client.openCollection(
          expectStr(params.appId, "appId"),
          expectStr(params.collection, "collection"),
        )
        const query: QueryOptions = {
          ...(params.where && typeof params.where === "object"
            ? { where: params.where as Record<string, unknown> }
            : {}),
          ...(typeof params.limit === "number" ? { limit: params.limit } : {}),
          ...(typeof params.offset === "number" ? { offset: params.offset } : {}),
        }
        return col.list(query)
      }

      case "records.get": {
        const col = await this.client.openCollection(
          expectStr(params.appId, "appId"),
          expectStr(params.collection, "collection"),
        )
        const id = expectStr(params.id, "id")
        const record = await col.get(id)
        if (record === undefined) {
          throw new Error(`Record "${id}" not found`)
        }
        return { id, data: record }
      }

      case "records.create": {
        const col = await this.client.openCollection(
          expectStr(params.appId, "appId"),
          expectStr(params.collection, "collection"),
        )
        const data = expectObject(params.data, "data")
        const id = typeof params.id === "string" ? params.id : undefined
        const entry = await col.create(data, id)
        await this.client.backend.flush()
        return entry
      }

      case "records.set": {
        const col = await this.client.openCollection(
          expectStr(params.appId, "appId"),
          expectStr(params.collection, "collection"),
        )
        const id = expectStr(params.id, "id")
        const data = expectObject(params.data, "data")
        const entry = await col.set(id, data)
        await this.client.backend.flush()
        return entry
      }

      case "records.patch": {
        const col = await this.client.openCollection(
          expectStr(params.appId, "appId"),
          expectStr(params.collection, "collection"),
        )
        const id = expectStr(params.id, "id")
        const data = expectObject(params.data, "data")
        const entry = await col.patch(id, data)
        await this.client.backend.flush()
        return entry
      }

      case "records.delete": {
        const col = await this.client.openCollection(
          expectStr(params.appId, "appId"),
          expectStr(params.collection, "collection"),
        )
        const id = expectStr(params.id, "id")
        const deleted = await col.delete(id)
        await this.client.backend.flush()
        return { id, deleted }
      }

      case "invite.device": {
        const baseUrl = typeof params.baseUrl === "string" ? params.baseUrl : undefined
        const created = await this.client.createDeviceLink(baseUrl)
        return { link: created.link, inviteId: created.inviteId, kind: "device" }
      }

      case "invite.person": {
        const personName = typeof params.personName === "string" ? params.personName : undefined
        const baseUrl = typeof params.baseUrl === "string" ? params.baseUrl : undefined
        const created = await this.client.createPersonInvitation({ personName, baseUrl })
        return { link: created.link, inviteId: created.inviteId, kind: "person" }
      }

      case "peer.stop": {
        setTimeout(() => {
          void this.close().finally(() => {
            this.#onStopRequested?.()
          })
        }, 25)
        return { stopping: true }
      }

      default:
        throw new Error(`Unknown peer RPC method: "${method}"`)
    }
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  })
  res.end(body)
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8")
        resolve((text.length ? JSON.parse(text) : {}) as T)
      } catch (error) {
        reject(new Error("Invalid JSON request body", { cause: error }))
      }
    })
    req.on("error", reject)
  })
}

function expectStr(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing required string parameter "${name}"`)
  }
  return value
}

function expectObject(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Missing required object parameter "${name}"`)
  }
  return value as Record<string, unknown>
}

function expectAudience(value: unknown): Audience {
  if (value !== "private" && value !== "family") {
    throw new Error(`Invalid audience "${String(value)}": expected "private" or "family"`)
  }
  return value
}

function expectStorageMode(value: unknown): CollectionStorageMode {
  if (value === undefined) return "inline"
  if (value !== "inline" && value !== "split") {
    throw new Error(`Invalid storage mode "${String(value)}": expected "inline" or "split"`)
  }
  return value
}
