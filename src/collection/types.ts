import type { Audience } from "../access/types.js"
import type { CollectionStorageMode } from "../registry/types.js"
import type { JsonSchemaObject } from "../schema/exportJsonSchema.js"

/** Automerge document shape for an inline collection holding records in one document. */
export interface InlineCollectionDoc<T = Record<string, unknown>> {
  /** Marker identifying an hsync collection document. */
  kind: "hsync.collection"
  /** Storage mode. */
  storage: "inline"
  /** Records keyed by record ID. */
  records: Record<string, T>
}

/** Pointer entry stored in a split collection's root index document. */
export interface SplitRecordPointer {
  /** AutomergeUrl of the standalone record document. */
  url: string
  /** Optional ISO timestamp when the pointer was written. */
  updatedAt?: string
}

/** Automerge document shape for a split collection's index document. */
export interface SplitCollectionDoc {
  /** Marker identifying an hsync collection document. */
  kind: "hsync.collection"
  /** Storage mode. */
  storage: "split"
  /** Map from record ID to standalone record document pointer. */
  records: Record<string, SplitRecordPointer>
}

/** Automerge document shape for an individual record in a split collection. */
export interface SplitRecordDoc<T = Record<string, unknown>> {
  /** Marker identifying an hsync split record document. */
  kind: "hsync.record"
  /** Record ID matching the key in the parent collection index. */
  id: string
  /** Record payload. */
  data: T
}

/** A record returned from collection queries with its stable ID. */
export interface CollectionEntry<T = Record<string, unknown>> {
  /** Stable record identifier. */
  id: string
  /** Record data. */
  data: T
}

/** Filter and pagination options for `collection.list()`. */
export interface QueryOptions {
  /** Equality filters by field path (e.g. `{ "watchedBy.herb": true, status: "open" }`). */
  where?: Record<string, unknown>
  /** Maximum number of entries to return. */
  limit?: number
  /** Number of entries to skip after sorting. */
  offset?: number
}

/** Metadata describing an opened collection. */
export interface CollectionMetadata {
  /** Owning app ID. */
  appId: string
  /** Collection name. */
  name: string
  /** Access audience ("private" or "family"). */
  audience: Audience
  /** Storage mode ("inline" or "split"). */
  storage: CollectionStorageMode
  /** Root collection AutomergeUrl. */
  documentUrl: string
  /** Registered JSON Schema for records in this collection. */
  schema: JsonSchemaObject
}
