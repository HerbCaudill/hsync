import type { KeyhiveDocHandle } from "../access/groupHelpers.js"
import { checkAdditiveSchemaChange } from "../schema/exportJsonSchema.js"
import type {
  AppRegistration,
  CollectionRegistration,
  PendingInvitationRecord,
  RegisterCollectionInput,
  RegistryDoc,
} from "./types.js"

/** Create an empty initial Registry document payload. */
export function createInitialRegistryDoc(): RegistryDoc {
  return {
    version: 1,
    apps: {},
    pendingInvitations: {},
  }
}

/** Wrapper around the well-known Registry Automerge document. */
export class Registry {
  readonly #handle: KeyhiveDocHandle<RegistryDoc>

  /** Wrap an already-ready Registry document handle. */
  constructor(
    /** Automerge DocHandle for the Registry document. */
    handle: KeyhiveDocHandle<RegistryDoc>,
  ) {
    this.#handle = handle
  }

  /** The Registry document's handle. */
  get handle(): KeyhiveDocHandle<RegistryDoc> {
    return this.#handle
  }

  /** AutomergeUrl of the Registry document. */
  get url(): string {
    return this.#handle.url
  }

  /** Current immutable snapshot of the Registry document. */
  snapshot(): RegistryDoc {
    return this.#handle.doc() ?? createInitialRegistryDoc()
  }

  /** List all registered apps sorted by ID. */
  listApps(): AppRegistration[] {
    const doc = this.snapshot()
    return Object.values(doc.apps ?? {}).sort((a, b) => a.id.localeCompare(b.id))
  }

  /** Get one registered app by ID, or undefined if not registered. */
  getApp(
    /** App ID. */
    appId: string,
  ): AppRegistration | undefined {
    return this.snapshot().apps?.[appId]
  }

  /** Get one registered collection by app ID and collection name. */
  getCollection(
    /** App ID. */
    appId: string,
    /** Collection name. */
    collectionName: string,
  ): CollectionRegistration | undefined {
    return this.snapshot().apps?.[appId]?.collections?.[collectionName]
  }

  /** Resolve the root collection AutomergeUrl for the current person's personalGroupId. */
  getCollectionDocumentUrl(
    /** App ID. */
    appId: string,
    /** Collection name. */
    collectionName: string,
    /** Current device's personalGroupId (used for `audience: "private"` collections). */
    personalGroupId: string,
  ): string | undefined {
    const col = this.getCollection(appId, collectionName)
    if (!col) return undefined
    if (col.audience === "family") return col.familyDocumentUrl
    return col.privateDocumentUrls?.[personalGroupId]
  }

  /**
   * Register or update an app and one of its collections in the Registry. A device still running an
   * older version of the app registers nothing, so it can't undo what a newer version registered.
   */
  registerCollection(
    /** Collection registration input. */
    input: RegisterCollectionInput,
  ): CollectionRegistration {
    const storageMode = input.storage ?? "inline"
    const existing = this.getCollection(input.appId, input.collectionName)

    if (existing) {
      if (existing.audience !== input.audience) {
        throw new Error(
          `Cannot change audience of ${input.appId}.${input.collectionName} from "${existing.audience}" to "${input.audience}"`,
        )
      }
      if (existing.storage !== storageMode) {
        throw new Error(
          `Cannot change storage mode of ${input.appId}.${input.collectionName} from "${existing.storage}" to "${storageMode}"`,
        )
      }
      if (!input.allowBreakingSchemaChange) {
        const issues = checkAdditiveSchemaChange(existing.schema, input.schema)
        if (issues.length > 0) {
          const isOlderVersion =
            checkAdditiveSchemaChange(input.schema, existing.schema).length === 0
          if (isOlderVersion) return existing
          const detail = issues.map(i => `${i.path}: ${i.message}`).join("; ")
          throw new Error(
            `Breaking schema change rejected for ${input.appId}.${input.collectionName}: ${detail}`,
          )
        }
      }
    }

    this.#handle.change(doc => {
      if (!doc.apps) doc.apps = {}
      if (!doc.apps[input.appId]) {
        doc.apps[input.appId] = {
          id: input.appId,
          name: input.appName ?? input.appId,
          ...(input.appDescription ? { description: input.appDescription } : {}),
          collections: {},
        }
      } else {
        if (input.appName) doc.apps[input.appId]!.name = input.appName
        if (input.appDescription !== undefined) {
          doc.apps[input.appId]!.description = input.appDescription
        }
      }

      const app = doc.apps[input.appId]!
      if (!app.collections[input.collectionName]) {
        app.collections[input.collectionName] = {
          name: input.collectionName,
          ...(input.description ? { description: input.description } : {}),
          audience: input.audience,
          storage: storageMode,
          schema: structuredClone(input.schema),
          ...(input.audience === "private" ? { privateDocumentUrls: {} } : {}),
        }
      } else {
        const col = app.collections[input.collectionName]!
        if (input.description !== undefined) col.description = input.description
        col.schema = structuredClone(input.schema)
      }

      if (input.documentUrl) {
        const col = app.collections[input.collectionName]!
        if (input.audience === "family") {
          col.familyDocumentUrl = input.documentUrl
        } else {
          if (!input.personalGroupId) {
            throw new Error("personalGroupId is required to record a private collection URL")
          }
          if (!col.privateDocumentUrls) col.privateDocumentUrls = {}
          col.privateDocumentUrls[input.personalGroupId] = input.documentUrl
        }
      }
    })

    return this.getCollection(input.appId, input.collectionName)!
  }

  /** Record the root collection document URL for a registered collection. */
  setCollectionDocumentUrl(
    /** App ID. */
    appId: string,
    /** Collection name. */
    collectionName: string,
    /** AutomergeUrl of the collection root document. */
    documentUrl: string,
    /** Current device's personalGroupId (required for private collections). */
    personalGroupId: string,
  ): void {
    const col = this.getCollection(appId, collectionName)
    if (!col) throw new Error(`Collection ${appId}.${collectionName} is not registered`)

    this.#handle.change(doc => {
      const target = doc.apps[appId]!.collections[collectionName]!
      if (target.audience === "family") {
        target.familyDocumentUrl = documentUrl
      } else {
        if (!target.privateDocumentUrls) target.privateDocumentUrls = {}
        target.privateDocumentUrls[personalGroupId] = documentUrl
      }
    })
  }

  /** Record a newly created one-time invitation in the Registry. */
  recordPendingInvitation(
    /** Base64url-encoded verifying key identifying the invitation. */
    inviteId: string,
    /** Invitation tracking record. */
    record: PendingInvitationRecord,
  ): void {
    this.#handle.change(doc => {
      if (!doc.pendingInvitations) doc.pendingInvitations = {}
      doc.pendingInvitations[inviteId] = { ...record }
    })
  }

  /** Mark a one-time invitation as redeemed so existing admin devices can revoke its key. */
  markInvitationRedeemed(
    /** Base64url-encoded verifying key identifying the invitation. */
    inviteId: string,
    /** Verifying key or personal group ID that redeemed the invitation. */
    redeemedBy: string,
  ): void {
    this.#handle.change(doc => {
      if (!doc.pendingInvitations) doc.pendingInvitations = {}
      const existing = doc.pendingInvitations[inviteId]
      if (existing) {
        existing.redeemedBy = redeemedBy
        existing.redeemedAt = new Date().toISOString()
      }
    })
  }

  /** Remove a finalized (revoked) invitation record from the Registry. */
  clearPendingInvitation(
    /** Base64url-encoded verifying key identifying the invitation. */
    inviteId: string,
  ): void {
    this.#handle.change(doc => {
      if (doc.pendingInvitations && inviteId in doc.pendingInvitations) {
        delete doc.pendingInvitations[inviteId]
      }
    })
  }

  /** Get one pending invitation entry by ID, if tracked. */
  getPendingInvitation(
    /** Base64url-encoded verifying key identifying the invitation. */
    inviteId: string,
  ): PendingInvitationRecord | undefined {
    return this.snapshot().pendingInvitations?.[inviteId]
  }

  /** List all pending invitation entries as `[inviteId, record]` tuples. */
  listPendingInvitations(): [string, PendingInvitationRecord][] {
    return Object.entries(this.snapshot().pendingInvitations ?? {})
  }

  /** Subscribe to changes on the Registry document. Returns an unsubscribe function. */
  subscribe(
    /** Callback invoked whenever the Registry document changes. */
    listener: (doc: RegistryDoc) => void,
  ): () => void {
    const onChange = () => listener(this.snapshot())
    this.#handle.on("change", onChange)
    return () => this.#handle.off("change", onChange)
  }
}
