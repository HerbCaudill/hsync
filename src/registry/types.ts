import type { Audience } from "../access/types.js"
import type { JsonSchemaObject } from "../schema/exportJsonSchema.js"

/** How records are stored inside a collection. */
export type CollectionStorageMode = "inline" | "split"

/** Metadata for one collection registered by an app in the Registry document. */
export interface CollectionRegistration {
  /** Collection name within the app (e.g. "items", "tasks"). */
  name: string
  /** Optional human/agent-readable description of the collection. */
  description?: string
  /** Who has access: one personal group ("private") or the family group ("family"). */
  audience: Audience
  /** Whether records live inline in one document ("inline") or in separate record documents ("split"). */
  storage: CollectionStorageMode
  /** Root collection AutomergeUrl for `audience: "family"` collections. */
  familyDocumentUrl?: string
  /** Root collection AutomergeUrls keyed by personalGroupId for `audience: "private"` collections. */
  privateDocumentUrls?: Record<string, string>
  /** Registered Draft 2020-12 JSON Schema for records in this collection. */
  schema: JsonSchemaObject
}

/** Metadata for one app registered in the well-known Registry document. */
export interface AppRegistration {
  /** Stable identifier for the app (e.g. "watchlist", "tasks", "shop"). */
  id: string
  /** Human-readable app name (e.g. "Watchlist"). */
  name: string
  /** Optional description of the app's purpose. */
  description?: string
  /** Collections owned by this app, keyed by collection name. */
  collections: Record<string, CollectionRegistration>
}

/** Record of an active or redeemed one-time invitation tracked in the Registry. */
export interface PendingInvitationRecord {
  /** Invitation kind ("device" or "person"). */
  kind: "device" | "person"
  /** Target group ID (personalGroupId for device links, familyGroupId for person invitations). */
  groupId: string
  /** Base64url-encoded 32-byte verifying key of the inviter device. */
  createdBy: string
  /** ISO 8601 timestamp when the invitation was created. */
  createdAt: string
  /** Base64url-encoded 32-byte verifying key (or personalGroupId) that redeemed the invitation. */
  redeemedBy?: string
  /** ISO 8601 timestamp when the invitation was redeemed. */
  redeemedAt?: string
}

/** Schema of the well-known Registry Automerge document shared with the family group. */
export interface RegistryDoc {
  /** Registry document format version. */
  version: 1
  /** Registered apps, keyed by app ID. */
  apps: Record<string, AppRegistration>
  /** Active or awaiting-revocation one-time invitations, keyed by inviteId. */
  pendingInvitations: Record<string, PendingInvitationRecord>
}

/** Options for registering or updating a collection in the Registry. */
export interface RegisterCollectionInput {
  /** App identifier (e.g. "watchlist"). */
  appId: string
  /** Optional app display name (defaults to `appId` if app is not yet registered). */
  appName?: string
  /** Optional app description. */
  appDescription?: string
  /** Collection name within the app (e.g. "items"). */
  collectionName: string
  /** Optional collection description. */
  description?: string
  /** Access audience ("private" or "family"). */
  audience: Audience
  /** Storage mode ("inline" default or "split"). */
  storage?: CollectionStorageMode
  /** Draft 2020-12 JSON Schema for records in this collection. */
  schema: JsonSchemaObject
  /** AutomergeUrl for the root collection document, if already created. */
  documentUrl?: string
  /** Current person's personalGroupId (required when setting `documentUrl` on a private collection). */
  personalGroupId?: string
  /** If true, allow breaking schema changes instead of enforcing additive-only evolution. */
  allowBreakingSchemaChange?: boolean
}
