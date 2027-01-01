import { hasHeads, type Doc } from "@automerge/automerge"
import { Repo, decodeHeads, type AutomergeUrl, type PeerId } from "@automerge/automerge-repo"
import { Identifier, Power } from "@keyhive/keyhive/slim"
import { Schema } from "effect"
import {
  base64UrlToBytes,
  bootstrapIdentity,
  bytesToBase64Url,
  bytesToHex,
  createDeviceLink,
  createPersonInvitation,
  documentIdFromUrl,
  grantGroupAccessToDoc,
  initWasm,
  parseKeyBytes,
  redeemInvitation,
  revokeInvitationKey,
  waitForCondition,
  waitForDocReady,
  type KeyhiveDocHandle,
  type Audience,
  type CreatedInvitation,
  type CreatedPersonInvitation,
  type IdentityConfig,
  type KeyhiveRepo,
  type SyncServerConfig,
} from "../access/index.js"
import {
  Collection,
  createInitialInlineCollectionDoc,
  createInitialSplitCollectionDoc,
  type InlineCollectionDoc,
  type SplitCollectionDoc,
} from "../collection/index.js"
import {
  Registry,
  createInitialRegistryDoc,
  type AppRegistration,
  type CollectionRegistration,
  type RegistryDoc,
} from "../registry/index.js"
import { exportJsonSchema, type JsonSchemaObject } from "../schema/index.js"
import { WebSocketNetworkAdapter } from "../transport/WebSocketTransport.js"
import { KeyhiveBackend, type SubductionNetworkAdapterInterface } from "../upstream/index.js"
import type {
  BootstrapClientOptions,
  CatchUpResult,
  DefineCollectionOptions,
  HsyncBaseOptions,
  JoinClientOptions,
  OpenClientOptions,
} from "./types.js"

/** High-level encrypted sync client for apps, Node peers, and CLI tools. */
export class HsyncClient {
  /** Persistent identity coordinates for this enrolled device. */
  readonly identity: IdentityConfig
  /** Underlying KeyhiveBackend. */
  readonly backend: KeyhiveBackend
  /** Automerge Repo configured with Keyhive handle extensions. */
  readonly repo: KeyhiveRepo
  /** Well-known Registry manager. */
  readonly registry: Registry
  /** Optional WebSocket adapter connected to the configured sync server. */
  readonly syncServerAdapter?: WebSocketNetworkAdapter

  readonly #readyTimeoutMs: number
  readonly #unsubscribeConnection?: () => void
  /** When the current connection to the sync server was made. */
  #connectedAt?: number
  readonly #collections = new Map<string, Collection<Record<string, unknown>>>()
  readonly #unsubscribeRegistry: () => void
  #defineQueue: Promise<void> = Promise.resolve()
  #finalizingInvitations = false
  #closed = false

  private constructor(params: {
    identity: IdentityConfig
    backend: KeyhiveBackend
    repo: KeyhiveRepo
    registry: Registry
    syncServerAdapter?: WebSocketNetworkAdapter
    readyTimeoutMs: number
  }) {
    this.identity = params.identity
    this.backend = params.backend
    this.repo = params.repo
    this.registry = params.registry
    this.syncServerAdapter = params.syncServerAdapter
    this.#readyTimeoutMs = params.readyTimeoutMs

    this.#unsubscribeConnection = this.syncServerAdapter?.subscribe(status => {
      this.#connectedAt = status === "connected" ? (this.#connectedAt ?? Date.now()) : undefined
    })

    // Automatically revoke redeemed one-time invitation keys whenever the Registry updates.
    this.#unsubscribeRegistry = this.registry.subscribe(() => {
      void this.finalizePendingInvitations().catch(() => {
        // Non-fatal: another sync round will retry if membership hasn't arrived yet.
      })
    })
  }

  /** Base64url-encoded 32-byte verifying key identifying this specific device. */
  get deviceId(): string {
    return bytesToBase64Url(this.backend.signer().verifyingKey())
  }

  /** Bootstrap the first device of a brand-new personal + family Keyhive setup. */
  static async bootstrap(
    /** Bootstrap options. */
    options: BootstrapClientOptions,
  ): Promise<{ client: HsyncClient; identity: IdentityConfig }> {
    initWasm()
    const { backend, repo, syncServerAdapter } = await createBackendAndRepo(
      options,
      options.syncServer,
    )
    const readyTimeoutMs = options.readyTimeoutMs ?? 20_000
    try {
      const identity = await bootstrapIdentity({
        repo,
        backend,
        initialRegistryDoc: createInitialRegistryDoc() as unknown as Record<string, unknown>,
        syncServer: options.syncServer,
        personName: options.personName,
        deviceName: options.deviceName,
      })
      const registryHandle = await waitForDocReady<RegistryDoc>(
        repo,
        identity.registryUrl as AutomergeUrl,
        readyTimeoutMs,
      )
      const client = new HsyncClient({
        identity,
        backend,
        repo,
        registry: new Registry(registryHandle),
        syncServerAdapter,
        readyTimeoutMs,
      })
      return { client, identity }
    } catch (error) {
      await repo.shutdown()
      throw error
    }
  }

  /** Enroll a new device by redeeming a one-time device link or person invitation. */
  static async join(
    /** Join options including the invitation link. */
    options: JoinClientOptions,
  ): Promise<{ client: HsyncClient; identity: IdentityConfig }> {
    initWasm()
    const { decodeInvitationLink } = await import("../access/invitationLinks.js")
    const preview = decodeInvitationLink(options.link)
    const syncServer = options.syncServer ?? preview.syncServer

    const { backend, repo, syncServerAdapter } = await createBackendAndRepo(options, syncServer)
    const readyTimeoutMs = options.readyTimeoutMs ?? 20_000
    let deviceConnectCleanup: (() => Promise<void>) | void = undefined

    try {
      const deviceVerifyingKey = backend.signer().verifyingKey()
      if (options.connectDeviceBackend) {
        deviceConnectCleanup = await options.connectDeviceBackend(backend, deviceVerifyingKey)
      }

      const redeemed = await redeemInvitation({
        link: options.link,
        deviceBackend: backend,
        deviceVerifyingKey,
        deviceName: options.deviceName,
        personName: options.personName,
        syncServer,
        connectInviteBackend: options.connectInviteBackend,
        timeoutMs: readyTimeoutMs,
      })

      const registryHandle = await waitForDocReady<RegistryDoc>(
        repo,
        redeemed.identity.registryUrl as AutomergeUrl,
        readyTimeoutMs,
      )
      const registry = new Registry(registryHandle)

      // Wait until the Registry reflects at least the commit where this invitation was recorded,
      // guaranteeing all apps and root collection URLs registered before invite creation are visible.
      await waitForCondition(() => registry.getPendingInvitation(redeemed.inviteId) !== undefined, {
        timeoutMs: Math.min(readyTimeoutMs, 10_000),
        intervalMs: 100,
        label: "registry invitation entry",
        backends: [backend],
      }).catch(() => {
        // Proceed if the invitation was created via low-level API without a Registry entry.
      })

      // Check one-time usage flag in the Registry (catches reuse even if inviter was offline).
      const pending = registry.getPendingInvitation(redeemed.inviteId)
      if (pending?.redeemedBy) {
        throw new Error("Invitation link has already been redeemed")
      }

      const redeemedBy =
        redeemed.kind === "device"
          ? bytesToBase64Url(deviceVerifyingKey)
          : redeemed.identity.personalGroupId
      registry.markInvitationRedeemed(redeemed.inviteId, redeemedBy)
      await backend.flush()
      backend.syncKeyhive()

      const client = new HsyncClient({
        identity: redeemed.identity,
        backend,
        repo,
        registry,
        syncServerAdapter,
        readyTimeoutMs,
      })
      return { client, identity: redeemed.identity }
    } catch (error) {
      if (deviceConnectCleanup) await deviceConnectCleanup()
      await repo.shutdown()
      throw error
    }
  }

  /** Open an already-enrolled device from its persisted storage and IdentityConfig. */
  static async open(
    /** Open options. */
    options: OpenClientOptions,
  ): Promise<HsyncClient> {
    initWasm()
    const { backend, repo, syncServerAdapter } = await createBackendAndRepo(
      options,
      options.identity.syncServer,
    )
    const readyTimeoutMs = options.readyTimeoutMs ?? 20_000
    try {
      const registryHandle = await waitForDocReady<RegistryDoc>(
        repo,
        options.identity.registryUrl as AutomergeUrl,
        readyTimeoutMs,
      )
      const client = new HsyncClient({
        identity: options.identity,
        backend,
        repo,
        registry: new Registry(registryHandle),
        syncServerAdapter,
        readyTimeoutMs,
      })
      void client.finalizePendingInvitations().catch(() => {})
      return client
    } catch (error) {
      await repo.shutdown()
      throw error
    }
  }

  /** Create a one-time device link adding a new device to this person's personal group. */
  async createDeviceLink(
    /** Optional app base URL (defaults to `hsync://join`). */
    baseUrl?: string,
  ): Promise<CreatedInvitation> {
    const created = await createDeviceLink({
      backend: this.backend,
      identity: this.identity,
      baseUrl,
    })
    this.registry.recordPendingInvitation(created.inviteId, {
      kind: "device",
      groupId: this.identity.personalGroupId,
      createdBy: this.deviceId,
      createdAt: new Date().toISOString(),
    })
    await this.backend.flush()
    this.backend.syncKeyhive()
    return created
  }

  /** Create a one-time person invitation creating a new person's personal group in the family group. */
  async createPersonInvitation(
    /** Optional person name and app base URL. */
    options: { personName?: string; baseUrl?: string } = {},
  ): Promise<CreatedPersonInvitation> {
    const created = await createPersonInvitation({
      backend: this.backend,
      identity: this.identity,
      personName: options.personName,
      baseUrl: options.baseUrl,
    })
    this.registry.recordPendingInvitation(created.inviteId, {
      kind: "person",
      groupId: this.identity.familyGroupId,
      createdBy: this.deviceId,
      createdAt: new Date().toISOString(),
    })
    await this.backend.flush()
    this.backend.syncKeyhive()
    return created
  }

  /**
   * Cryptographically revoke any redeemed one-time invitation keys that this device can
   * safely finalize (invitations not redeemed by this device itself).
   */
  async finalizePendingInvitations(): Promise<string[]> {
    if (this.#closed || this.#finalizingInvitations) return []
    this.#finalizingInvitations = true
    const finalized: string[] = []
    try {
      const registryDocId = documentIdFromUrl(this.identity.registryUrl)
      try {
        for (const [inviteId, record] of this.registry.listPendingInvitations()) {
          if (!record.redeemedBy) continue
          // Never let the newly enrolled device revoke the invite key it descended from.
          if (
            record.redeemedBy === this.deviceId ||
            record.redeemedBy === this.identity.personalGroupId
          ) {
            continue
          }
          // Only finalize invitations targeting a group this device belongs to.
          if (
            record.groupId !== this.identity.personalGroupId &&
            record.groupId !== this.identity.familyGroupId
          ) {
            continue
          }

          // Confirm our local Keyhive already knows the new member before revoking the invite key
          // so `retainAllOtherMembers: true` re-delegates directly to the new member.
          if (record.kind === "device") {
            const memberId = new Identifier(base64UrlToBytes(record.redeemedBy))
            let hasAccess = false
            try {
              hasAccess = !!(await this.backend.keyhive().accessForDoc(memberId, registryDocId))
            } finally {
              memberId.free()
            }
            if (!hasAccess) continue
          } else {
            const groupIdBytes = base64UrlToBytes(record.redeemedBy)
            const knowsGroup = await this.backend.keyhive().queue.run(async () => {
              const { GroupId } = await import("@keyhive/keyhive/slim")
              const gid = new GroupId(groupIdBytes)
              try {
                return await this.backend.keyhive().keyhive().hasGroup(gid)
              } finally {
                gid.free()
              }
            })
            if (!knowsGroup) continue
          }

          await revokeInvitationKey(this.backend, inviteId, record.groupId)
          this.registry.clearPendingInvitation(inviteId)
          finalized.push(inviteId)
        }
      } finally {
        registryDocId.free()
      }
      if (finalized.length > 0) {
        await this.backend.flush()
        this.backend.syncKeyhive()
      }
      return finalized
    } finally {
      this.#finalizingInvitations = false
    }
  }

  /**
   * Register (or update) a collection in the Registry, create its root document with the
   * right Keyhive audience group if needed, and return a live `Collection`.
   */
  async defineCollection<
    T extends Record<string, unknown> = Record<string, unknown>,
    S extends Schema.Top = Schema.Top,
  >(
    /** Collection definition and schema. */
    options: DefineCollectionOptions<S>,
  ): Promise<Collection<T>> {
    const task = this.#defineQueue.then(() => this.#defineCollectionSequential<T, S>(options))
    this.#defineQueue = task.then(
      () => {},
      () => {},
    )
    return task
  }

  async #defineCollectionSequential<
    T extends Record<string, unknown> = Record<string, unknown>,
    S extends Schema.Top = Schema.Top,
  >(options: DefineCollectionOptions<S>): Promise<Collection<T>> {
    const jsonSchema: JsonSchemaObject = Schema.isSchema(options.schema)
      ? exportJsonSchema(options.schema)
      : options.schema
    const storageMode = options.storage ?? "inline"

    this.registry.registerCollection({
      appId: options.appId,
      appName: options.appName,
      appDescription: options.appDescription,
      collectionName: options.name,
      description: options.description,
      audience: options.audience,
      storage: storageMode,
      schema: jsonSchema,
      allowBreakingSchemaChange: options.allowBreakingSchemaChange,
    })

    let documentUrl = this.registry.getCollectionDocumentUrl(
      options.appId,
      options.name,
      this.identity.personalGroupId,
    )

    if (!documentUrl) {
      const initialDoc =
        storageMode === "inline"
          ? createInitialInlineCollectionDoc<T>()
          : createInitialSplitCollectionDoc()
      const handle = await this.repo.create(initialDoc)
      await grantGroupAccessToDoc(handle, this.#audienceGroupBytes(options.audience), Power.admin())
      await this.backend.flush()
      this.backend.syncKeyhive()
      documentUrl = handle.url
      this.registry.setCollectionDocumentUrl(
        options.appId,
        options.name,
        documentUrl,
        this.identity.personalGroupId,
      )
      await this.backend.flush()
    }

    return this.openCollection<T>(options.appId, options.name)
  }

  /** Open any collection registered in the Registry without requiring app-specific code. */
  async openCollection<T extends Record<string, unknown> = Record<string, unknown>>(
    /** Registered app ID. */
    appId: string,
    /** Registered collection name. */
    collectionName: string,
  ): Promise<Collection<T>> {
    const registration = this.registry.getCollection(appId, collectionName)
    if (!registration) {
      throw new Error(`Collection "${appId}.${collectionName}" is not registered in the Registry`)
    }

    let documentUrl = this.registry.getCollectionDocumentUrl(
      appId,
      collectionName,
      this.identity.personalGroupId,
    )

    // For a private collection that another person registered, initialize this person's own root doc.
    if (!documentUrl && registration.audience === "private") {
      const initialDoc =
        registration.storage === "inline"
          ? createInitialInlineCollectionDoc<T>()
          : createInitialSplitCollectionDoc()
      const handle = await this.repo.create(initialDoc)
      await grantGroupAccessToDoc(handle, this.#audienceGroupBytes("private"), Power.admin())
      await this.backend.flush()
      this.backend.syncKeyhive()
      documentUrl = handle.url
      this.registry.setCollectionDocumentUrl(
        appId,
        collectionName,
        documentUrl,
        this.identity.personalGroupId,
      )
      await this.backend.flush()
    }

    if (!documentUrl) {
      throw new Error(
        `Collection "${appId}.${collectionName}" has no root document URL recorded yet`,
      )
    }

    const cacheKey = `${appId}.${collectionName}:${documentUrl}`
    const cached = this.#collections.get(cacheKey)
    if (cached) return cached as unknown as Collection<T>

    const rootHandle = await waitForDocReady<InlineCollectionDoc<T> | SplitCollectionDoc>(
      this.repo,
      documentUrl as AutomergeUrl,
      this.#readyTimeoutMs,
    )

    const collection = new Collection<T>({
      metadata: {
        appId,
        name: collectionName,
        audience: registration.audience,
        storage: registration.storage,
        documentUrl,
        schema: registration.schema,
      },
      repo: this.repo,
      backend: this.backend,
      rootHandle,
      audienceGroupBytes: this.#audienceGroupBytes(registration.audience),
      loadTimeoutMs: this.#readyTimeoutMs,
    })

    this.#collections.set(cacheKey, collection as unknown as Collection<Record<string, unknown>>)
    return collection
  }

  /** List all registered apps from the Registry. */
  listApps(): AppRegistration[] {
    return this.registry.listApps()
  }

  /** Get one registered app by ID. */
  getApp(
    /** App ID. */
    appId: string,
  ): AppRegistration | undefined {
    return this.registry.getApp(appId)
  }

  /** Get the registered JSON Schema for a collection, or all schemas for an app. */
  getSchema(
    /** App ID. */
    appId: string,
    /** Optional collection name. */
    collectionName?: string,
  ): JsonSchemaObject | Record<string, JsonSchemaObject> | undefined {
    const app = this.registry.getApp(appId)
    if (!app) return undefined
    if (collectionName) return app.collections[collectionName]?.schema
    const schemas: Record<string, JsonSchemaObject> = {}
    for (const [name, col] of Object.entries(app.collections)) schemas[name] = col.schema
    return schemas
  }

  /** Get one collection registration metadata entry. */
  getCollectionRegistration(
    /** App ID. */
    appId: string,
    /** Collection name. */
    collectionName: string,
  ): CollectionRegistration | undefined {
    return this.registry.getCollection(appId, collectionName)
  }

  /** Trigger a Keyhive sync round and flush pending writes to local storage. */
  async sync(): Promise<void> {
    this.backend.syncKeyhive()
    await this.backend.flush()
    await this.finalizePendingInvitations()
  }

  /**
   * Wait until this device has everything the sync server has for the Registry and every open
   * collection. A device that has just started answers from its saved copy until then.
   */
  async catchUp(
    /** How long to wait before giving up. */
    { timeoutMs = 10_000 }: { timeoutMs?: number } = {},
  ): Promise<CatchUpResult> {
    const { syncServer } = this.identity
    if (!syncServer) return "local-only"
    if (!syncServer.verifyingKey) return "unconfirmed"
    const serverId = bytesToHex(parseKeyBytes(syncServer.verifyingKey)) as PeerId

    /** Whether a document includes the latest version the server reported on this connection. */
    const isCurrent = (handle: KeyhiveDocHandle<unknown>) => {
      const report = handle.getSyncInfo(serverId)
      if (!report || this.#connectedAt === undefined) return false
      if (report.lastSyncTimestamp < this.#connectedAt) return false
      return hasHeads(handle.doc() as Doc<unknown>, decodeHeads(report.lastHeads))
    }

    const isCaughtUp = () =>
      [this.registry.handle as KeyhiveDocHandle<unknown>]
        .concat([...this.#collections.values()].flatMap(collection => collection.handles))
        .every(isCurrent)

    try {
      await waitForCondition(isCaughtUp, { timeoutMs, intervalMs: 20, label: "sync server" })
      return "up-to-date"
    } catch {
      return "unconfirmed"
    }
  }

  /** Flush pending state and close the Repo, KeyhiveBackend, and network adapters. */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#unsubscribeRegistry()
    this.#unsubscribeConnection?.()
    this.#collections.clear()
    await this.backend.flush().catch(() => {})
    await this.repo.shutdown()
  }

  #audienceGroupBytes(audience: Audience): Uint8Array {
    return base64UrlToBytes(
      audience === "family" ? this.identity.familyGroupId : this.identity.personalGroupId,
    )
  }
}

async function createBackendAndRepo(
  options: HsyncBaseOptions,
  syncServer?: SyncServerConfig,
): Promise<{
  backend: KeyhiveBackend
  repo: KeyhiveRepo
  syncServerAdapter?: WebSocketNetworkAdapter
}> {
  const relays: Uint8Array[] = []
  const network: SubductionNetworkAdapterInterface[] = [...(options.network ?? [])]
  let syncServerAdapter: WebSocketNetworkAdapter | undefined

  if (syncServer) {
    if (syncServer.verifyingKey) relays.push(parseKeyBytes(syncServer.verifyingKey))
    syncServerAdapter = new WebSocketNetworkAdapter(
      syncServer.serviceName
        ? { url: syncServer.url, serviceName: syncServer.serviceName }
        : syncServer.url,
    )
    network.push(syncServerAdapter)
  }

  const backend = await KeyhiveBackend.load({
    storage: options.storage,
    relays,
    network,
    syncIntervalMs: options.syncIntervalMs,
    syncTimeoutMilliseconds: options.syncTimeoutMilliseconds,
  })
  const repo: KeyhiveRepo = new Repo({ backend })
  return { backend, repo, syncServerAdapter }
}
