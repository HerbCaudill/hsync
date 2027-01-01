import type { Schema } from "effect"
import type { Audience, IdentityConfig, SyncServerConfig } from "../access/types.js"
import type { CollectionStorageMode } from "../registry/types.js"
import type { JsonSchemaObject } from "../schema/exportJsonSchema.js"
import type {
  KeyhiveBackend,
  SubductionNetworkAdapterInterface,
  SubductionStorageAdapterInterface,
} from "../upstream/index.js"

/** Shared backend options accepted by `HsyncClient.bootstrap`, `join`, and `open`. */
export interface HsyncBaseOptions {
  /** Key/value storage adapter (`IndexedDBStorageAdapter`, `SqliteStorageAdapter`, or `MemoryStorageAdapter`). */
  storage: SubductionStorageAdapterInterface
  /** Optional extra network adapters in addition to the configured sync server. */
  network?: readonly SubductionNetworkAdapterInterface[]
  /** Optional Keyhive sync poll interval in ms (defaults to 2000ms). */
  syncIntervalMs?: number | null
  /** Optional sync roundtrip timeout in ms. */
  syncTimeoutMilliseconds?: number
  /** Timeout for waiting on documents/sync readiness in ms (default 20000ms). */
  readyTimeoutMs?: number
}

/** Options for bootstrapping the very first device (`HsyncClient.bootstrap`). */
export interface BootstrapClientOptions extends HsyncBaseOptions {
  /** Optional sync server connection settings. */
  syncServer?: SyncServerConfig
  /** Optional display name for the first person (e.g. "Herb"). */
  personName?: string
  /** Optional display name for this first device (e.g. "Mac"). */
  deviceName?: string
}

/** Options for enrolling a new device via a device link or person invitation (`HsyncClient.join`). */
export interface JoinClientOptions extends HsyncBaseOptions {
  /** One-time device link or person invitation URL / fragment / token. */
  link: string
  /** Optional display name for this device. */
  deviceName?: string
  /** Optional display name override for the person. */
  personName?: string
  /** Optional sync server override if not embedded in the link. */
  syncServer?: SyncServerConfig
  /** Optional hook to connect the temporary invitation backend (primarily for direct/test transport). */
  connectInviteBackend?: (
    inviteBackend: KeyhiveBackend,
    inviteVerifyingKey: Uint8Array,
  ) => Promise<(() => Promise<void>) | void>
  /** Optional hook to connect the new device backend before redeeming (primarily for direct/test transport). */
  connectDeviceBackend?: (
    deviceBackend: KeyhiveBackend,
    deviceVerifyingKey: Uint8Array,
  ) => Promise<(() => Promise<void>) | void>
}

/** Options for opening an already-enrolled device (`HsyncClient.open`). */
export interface OpenClientOptions extends HsyncBaseOptions {
  /** Previously saved identity coordinates from `bootstrap` or `join`. */
  identity: IdentityConfig
}

/** Input for defining/opening a typed or untyped collection via `HsyncClient.defineCollection`. */
export interface DefineCollectionOptions<S extends Schema.Top = Schema.Top> {
  /** App ID (e.g. "watchlist", "tasks"). */
  appId: string
  /** Optional human-readable app name. */
  appName?: string
  /** Optional app description. */
  appDescription?: string
  /** Collection name within the app (e.g. "items"). */
  name: string
  /** Optional collection description. */
  description?: string
  /** Who can access this collection: "private" (personal group) or "family" (family group). */
  audience: Audience
  /** Storage mode: "inline" (default, one doc per collection) or "split" (one doc per record). */
  storage?: CollectionStorageMode
  /** Effect Schema v4 schema OR a pre-exported Draft 2020-12 JSON Schema object. */
  schema: S | JsonSchemaObject
  /** If true, allow breaking schema changes instead of enforcing additive-only evolution. */
  allowBreakingSchemaChange?: boolean
}

/**
 * Whether a device has everything the sync server has: `unconfirmed` if it couldn't find out in
 * time, such as when it's offline, and `local-only` if it has no sync server.
 */
export type CatchUpResult = "up-to-date" | "unconfirmed" | "local-only"
