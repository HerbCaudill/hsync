import {
  parseAutomergeUrl,
  type AutomergeUrl,
  type DocHandle,
  type Repo,
} from "@automerge/automerge-repo"
import { DocumentId, GroupId, Identifier, Power } from "@keyhive/keyhive/slim"
import { base64UrlToBytes, bytesToBase64Url } from "./encoding.js"
import type { KeyhiveBackend, KeyhiveExtensions } from "../upstream/index.js"

/** A Repo configured with KeyhiveBackend handle extensions. */
export type KeyhiveRepo = Repo<KeyhiveExtensions>

/** A DocHandle carrying Keyhive extensions (`handle.keyhive()`). */
export type KeyhiveDocHandle<T> = DocHandle<T, KeyhiveExtensions>

/** Serialize a Keyhive GroupId to a base64url string. */
export function groupIdToString(
  /** Keyhive group ID. */
  groupId: GroupId,
): string {
  return bytesToBase64Url(groupId.toBytes())
}

/** Deserialize a base64url string to a Keyhive GroupId. */
export function groupIdFromString(
  /** Base64url-encoded 32-byte group ID. */
  encoded: string,
): GroupId {
  return new GroupId(base64UrlToBytes(encoded))
}

/** Extract the raw 32-byte Keyhive DocumentId bytes from an AutomergeUrl. */
export function documentIdFromUrl(
  /** Automerge document URL. */
  url: string,
): DocumentId {
  const { binaryDocumentId } = parseAutomergeUrl(url as AutomergeUrl)
  return new DocumentId(binaryDocumentId)
}

/** Grant a Keyhive group access to a document handle. */
export async function grantGroupAccessToDoc<T>(
  /** Document handle with Keyhive extensions. */
  handle: KeyhiveDocHandle<T>,
  /** 32-byte group ID bytes. */
  groupIdBytes: Uint8Array,
  /** Access level to grant (defaults to Admin so group members can manage devices/docs). */
  power: Power = Power.admin(),
): Promise<void> {
  const groupIdentifier = new Identifier(groupIdBytes)
  try {
    await handle.keyhive().addMember(groupIdentifier, power)
  } finally {
    groupIdentifier.free()
  }
}

/** Poll until `predicate` returns true, nudging Keyhive sync on each interval. */
export async function waitForCondition(
  /** Async predicate returning true once the desired state has arrived. */
  predicate: () => Promise<boolean> | boolean,
  /** Optional timeout, poll interval, and backends to nudge. */
  options: {
    timeoutMs?: number
    intervalMs?: number
    label?: string
    backends?: readonly KeyhiveBackend[]
  } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 20_000
  const intervalMs = options.intervalMs ?? 100
  const deadline = Date.now() + timeoutMs

  while (true) {
    if (await predicate()) return
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${options.label ?? "condition"} after ${timeoutMs}ms`)
    }
    if (options.backends) {
      for (const backend of options.backends) backend.syncKeyhive()
    }
    await sleep(intervalMs)
  }
}

/** Check whether a KeyhiveBackend knows about a group ID. */
export async function hasKeyhiveGroup(
  /** Backend to inspect. */
  backend: KeyhiveBackend,
  /** 32-byte group ID bytes. */
  groupIdBytes: Uint8Array,
): Promise<boolean> {
  const local = backend.keyhive()
  return local.queue.run(async () => {
    const groupId = new GroupId(groupIdBytes)
    try {
      return await local.keyhive().hasGroup(groupId)
    } finally {
      groupId.free()
    }
  })
}

/** Check whether a KeyhiveBackend knows about a document URL. */
export async function hasKeyhiveDocument(
  /** Backend to inspect. */
  backend: KeyhiveBackend,
  /** AutomergeUrl of the document. */
  url: string,
): Promise<boolean> {
  const local = backend.keyhive()
  return local.queue.run(async () => {
    const docId = documentIdFromUrl(url)
    try {
      return await local.keyhive().hasDocument(docId)
    } finally {
      docId.free()
    }
  })
}

/** Wait until a document at `url` is ready and readable in `repo`. */
export function waitForDocReady<T>(
  /** Keyhive-backed Repo. */
  repo: KeyhiveRepo,
  /** AutomergeUrl of the document to load. */
  url: AutomergeUrl,
  /** Maximum time to wait in milliseconds. */
  timeoutMs = 20_000,
): Promise<KeyhiveDocHandle<T>> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      unsubscribe()
      reject(new Error(`Document ${url} was not ready after ${timeoutMs}ms`))
    }, timeoutMs)

    const unsubscribe = repo.query<T>(url).subscribe(state => {
      if (settled || state.status !== "ready") return
      settled = true
      clearTimeout(timer)
      queueMicrotask(() => unsubscribe())
      resolve(state.handle)
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
