import type { AutomergeUrl } from "@automerge/automerge-repo"
import { Power } from "@keyhive/keyhive/slim"
import {
  grantGroupAccessToDoc,
  waitForDocReady,
  type KeyhiveDocHandle,
  type KeyhiveRepo,
} from "../access/groupHelpers.js"
import { assignChanges, replaceContents } from "./assignChanges.js"
import { assertValidRecord } from "../schema/validateRecord.js"
import type {
  CollectionEntry,
  CollectionMetadata,
  InlineCollectionDoc,
  QueryOptions,
  SplitCollectionDoc,
  SplitRecordDoc,
} from "./types.js"
import type { KeyhiveBackend } from "../upstream/index.js"

/** Construction options for `Collection`. */
export interface CollectionConstructorOptions<T> {
  /** Collection metadata from the Registry. */
  metadata: CollectionMetadata
  /** Keyhive-backed Automerge Repo. */
  repo: KeyhiveRepo
  /** Underlying KeyhiveBackend (used for flushing new split record docs). */
  backend: KeyhiveBackend
  /** Root document handle (either inline or split index). */
  rootHandle: KeyhiveDocHandle<InlineCollectionDoc<T> | SplitCollectionDoc>
  /** 32-byte Keyhive group ID matching this collection's audience. */
  audienceGroupBytes: Uint8Array
  /** Optional timeout for loading split record documents (default 20000ms). */
  loadTimeoutMs?: number
}

/** A reactive, schema-validated collection of records backed by Automerge + Keyhive. */
export class Collection<T extends Record<string, unknown> = Record<string, unknown>> {
  /** Metadata describing this collection's app, audience, storage mode, and schema. */
  readonly metadata: CollectionMetadata
  readonly #repo: KeyhiveRepo
  readonly #backend: KeyhiveBackend
  readonly #rootHandle: KeyhiveDocHandle<InlineCollectionDoc<T> | SplitCollectionDoc>
  readonly #audienceGroupBytes: Uint8Array
  readonly #loadTimeoutMs: number
  readonly #splitHandles = new Map<string, KeyhiveDocHandle<SplitRecordDoc<T>>>()

  /** Create a Collection wrapper around an already-ready root document handle. */
  constructor(
    /** Collection dependencies and handles. */
    options: CollectionConstructorOptions<T>,
  ) {
    this.metadata = options.metadata
    this.#repo = options.repo
    this.#backend = options.backend
    this.#rootHandle = options.rootHandle
    this.#audienceGroupBytes = new Uint8Array(options.audienceGroupBytes)
    this.#loadTimeoutMs = options.loadTimeoutMs ?? 20_000
  }

  /** AutomergeUrl of the collection's root document. */
  get url(): string {
    return this.#rootHandle.url
  }

  /** Handles of every document this collection has loaded. */
  get handles(): KeyhiveDocHandle<unknown>[] {
    return [this.#rootHandle, ...this.#splitHandles.values()] as KeyhiveDocHandle<unknown>[]
  }

  /** List records matching optional filter and pagination options, sorted by record ID. */
  async list(
    /** Optional filter and pagination options. */
    query?: QueryOptions,
  ): Promise<CollectionEntry<T>[]> {
    let entries: CollectionEntry<T>[]

    if (this.metadata.storage === "inline") {
      const doc = this.#rootHandle.doc() as InlineCollectionDoc<T>
      entries = Object.entries(doc.records ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, data]) => ({ id, data: structuredClone(data) }))
    } else {
      const doc = this.#rootHandle.doc() as SplitCollectionDoc
      const pointers = Object.entries(doc.records ?? {}).sort(([a], [b]) => a.localeCompare(b))
      entries = await Promise.all(
        pointers.map(async ([id, pointer]) => {
          const handle = await this.#loadSplitHandle(pointer.url)
          return { id, data: structuredClone(handle.doc()!.data) }
        }),
      )
    }

    if (query?.where) {
      entries = entries.filter(entry => matchesWhere(entry.data, query.where!))
    }
    const offset = query?.offset ?? 0
    if (offset > 0) entries = entries.slice(offset)
    if (query?.limit !== undefined) entries = entries.slice(0, query.limit)
    return entries
  }

  /** Get one record by ID, or undefined if it does not exist. */
  async get(
    /** Record ID. */
    id: string,
  ): Promise<T | undefined> {
    if (this.metadata.storage === "inline") {
      const doc = this.#rootHandle.doc() as InlineCollectionDoc<T>
      const record = doc.records?.[id]
      return record === undefined ? undefined : structuredClone(record)
    }

    const doc = this.#rootHandle.doc() as SplitCollectionDoc
    const pointer = doc.records?.[id]
    if (!pointer) return undefined
    const handle = await this.#loadSplitHandle(pointer.url)
    const recordDoc = handle.doc()
    return recordDoc ? structuredClone(recordDoc.data) : undefined
  }

  /** Create or replace a record at `id`, validating against the collection's JSON Schema. */
  async set(
    /** Record ID. */
    id: string,
    /** Complete record payload. */
    data: T,
  ): Promise<CollectionEntry<T>> {
    const clean = stripUndefined(data) as T
    assertValidRecord(this.metadata.schema, clean)

    if (this.metadata.storage === "inline") {
      ;(this.#rootHandle as KeyhiveDocHandle<InlineCollectionDoc<T>>).change(doc => {
        if (!doc.records) doc.records = {}
        const current = doc.records[id] as Record<string, unknown> | undefined
        if (current) replaceContents(current, clean)
        else doc.records[id] = structuredClone(clean)
      })
      return { id, data: structuredClone(clean) }
    }

    const indexDoc = this.#rootHandle.doc() as SplitCollectionDoc
    const existingPointer = indexDoc.records?.[id]
    if (existingPointer) {
      const handle = await this.#loadSplitHandle(existingPointer.url)
      handle.change(doc => {
        replaceContents(doc.data as Record<string, unknown>, clean)
      })
      return { id, data: structuredClone(clean) }
    }

    // Create a standalone document for this record and grant the collection's audience group.
    const childHandle = await this.#repo.create<SplitRecordDoc<T>>({
      kind: "hsync.record",
      id,
      data: structuredClone(clean),
    })
    await grantGroupAccessToDoc(childHandle, this.#audienceGroupBytes, Power.admin())
    await this.#backend.flush()
    this.#splitHandles.set(childHandle.url, childHandle)
    ;(this.#rootHandle as KeyhiveDocHandle<SplitCollectionDoc>).change(doc => {
      if (!doc.records) doc.records = {}
      doc.records[id] = { url: childHandle.url, updatedAt: new Date().toISOString() }
    })
    return { id, data: structuredClone(clean) }
  }

  /** Create a new record with an auto-generated UUID (or explicit `id`), rejecting collisions. */
  async create(
    /** Complete record payload. */
    data: T,
    /** Optional explicit record ID; defaults to a random UUID. */
    id: string = crypto.randomUUID(),
  ): Promise<CollectionEntry<T>> {
    const existing = await this.get(id)
    if (existing !== undefined) {
      throw new Error(
        `Record "${id}" already exists in ${this.metadata.appId}.${this.metadata.name}`,
      )
    }
    return this.set(id, data)
  }

  /**
   * Merge top-level fields from `partial` into an existing record, validate the resulting
   * complete record against the collection's JSON Schema, and commit only the changed keys.
   */
  async patch(
    /** Record ID to update. */
    id: string,
    /** Partial fields to merge into the existing record. */
    partial: Partial<T>,
  ): Promise<CollectionEntry<T>> {
    const existing = await this.get(id)
    if (existing === undefined) {
      throw new Error(`Record "${id}" not found in ${this.metadata.appId}.${this.metadata.name}`)
    }

    const cleanPatch = stripUndefined(partial) as Record<string, unknown>
    const merged = { ...existing, ...cleanPatch } as T
    assertValidRecord(this.metadata.schema, merged)

    if (this.metadata.storage === "inline") {
      ;(this.#rootHandle as KeyhiveDocHandle<InlineCollectionDoc<T>>).change(doc => {
        const target = doc.records?.[id] as Record<string, unknown> | undefined
        if (!target) return
        assignChanges(target, cleanPatch)
      })
      return { id, data: structuredClone(merged) }
    }

    const indexDoc = this.#rootHandle.doc() as SplitCollectionDoc
    const pointer = indexDoc.records?.[id]
    if (!pointer) {
      throw new Error(`Record "${id}" not found in ${this.metadata.appId}.${this.metadata.name}`)
    }
    const handle = await this.#loadSplitHandle(pointer.url)
    handle.change(doc => {
      assignChanges(doc.data as Record<string, unknown>, cleanPatch)
    })
    return { id, data: structuredClone(merged) }
  }

  /** Delete a record by ID. Returns true if a record existed and was removed. */
  async delete(
    /** Record ID to remove. */
    id: string,
  ): Promise<boolean> {
    if (this.metadata.storage === "inline") {
      const doc = this.#rootHandle.doc() as InlineCollectionDoc<T>
      if (!doc.records || !(id in doc.records)) return false
      ;(this.#rootHandle as KeyhiveDocHandle<InlineCollectionDoc<T>>).change(d => {
        delete d.records[id]
      })
      return true
    }

    const doc = this.#rootHandle.doc() as SplitCollectionDoc
    const pointer = doc.records?.[id]
    if (!pointer) return false
    ;(this.#rootHandle as KeyhiveDocHandle<SplitCollectionDoc>).change(d => {
      delete d.records[id]
    })
    this.#splitHandles.delete(pointer.url)
    return true
  }

  /** Subscribe to changes on this collection (root doc and any loaded split record docs). */
  subscribe(
    /** Callback invoked whenever data in this collection changes. */
    listener: () => void,
  ): () => void {
    const onChange = () => listener()
    this.#rootHandle.on("change", onChange)
    for (const handle of this.#splitHandles.values()) handle.on("change", onChange)
    return () => {
      this.#rootHandle.off("change", onChange)
      for (const handle of this.#splitHandles.values()) handle.off("change", onChange)
    }
  }

  async #loadSplitHandle(url: string): Promise<KeyhiveDocHandle<SplitRecordDoc<T>>> {
    const cached = this.#splitHandles.get(url)
    if (cached) return cached
    const handle = await waitForDocReady<SplitRecordDoc<T>>(
      this.#repo,
      url as AutomergeUrl,
      this.#loadTimeoutMs,
    )
    this.#splitHandles.set(url, handle)
    return handle
  }
}

/** Create an empty initial inline collection document. */
export function createInitialInlineCollectionDoc<T>(): InlineCollectionDoc<T> {
  return {
    kind: "hsync.collection",
    storage: "inline",
    records: {},
  }
}

/** Create an empty initial split collection index document. */
export function createInitialSplitCollectionDoc(): SplitCollectionDoc {
  return {
    kind: "hsync.collection",
    storage: "split",
    records: {},
  }
}

function matchesWhere(record: Record<string, unknown>, where: Record<string, unknown>): boolean {
  for (const [path, expected] of Object.entries(where)) {
    const actual = getByDotPath(record, path)
    if (actual !== expected) return false
  }
  return true
}

function getByDotPath(obj: unknown, path: string): unknown {
  let current: unknown = obj
  for (const segment of path.split(".")) {
    if (current === null || current === undefined || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefined)
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = stripUndefined(entry)
    }
    return out
  }
  return value
}
