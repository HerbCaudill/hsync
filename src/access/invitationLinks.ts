import { decode as decodeCbor, encode as encodeCbor } from "cbor-x"
import {
  parseAutomergeUrl,
  stringifyAutomergeUrl,
  type AutomergeUrl,
  type BinaryDocumentId,
} from "@automerge/automerge-repo"
import { base64UrlToBytes, bytesToBase64Url, parseKeyBytes } from "./encoding.js"
import type { InvitationPayload, SyncServerConfig } from "./types.js"

const FRAGMENT_PREFIX = "hsync="
const DEFAULT_BASE_URL = "hsync://join"

/** Encode an invitation payload into a URL whose fragment holds the one-time key. */
export function encodeInvitationLink(
  /** Invitation payload to encode. */
  payload: InvitationPayload,
  /** Optional app URL (e.g. `https://watchlist.herbcaudill.com/join`). Defaults to `hsync://join`. */
  baseUrl = DEFAULT_BASE_URL,
): string {
  const encodedBytes = new Uint8Array(encodeCbor(toWire(payload)))
  const token = bytesToBase64Url(encodedBytes)
  const cleanBase = baseUrl.split("#")[0] ?? DEFAULT_BASE_URL
  return `${cleanBase}#${FRAGMENT_PREFIX}${token}`
}

/** Decode a device link or person invitation from a full URL, fragment, or bare token. */
export function decodeInvitationLink(
  /** Full URL, `#hsync=...` fragment, or bare base64url token. */
  linkOrToken: string,
): InvitationPayload {
  const token = extractToken(linkOrToken)
  let raw: unknown
  try {
    raw = decodeCbor(base64UrlToBytes(token))
  } catch (cause) {
    throw new Error("Invalid invitation link: failed to decode payload", { cause })
  }
  return fromWire(raw)
}

function extractToken(input: string): string {
  const trimmed = input.trim()
  const hashIndex = trimmed.indexOf("#")
  const fragment = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : trimmed
  if (fragment.startsWith(FRAGMENT_PREFIX)) return fragment.slice(FRAGMENT_PREFIX.length)
  // Support URL fragments with multiple query-like params (e.g. `#foo=1&hsync=...`)
  const params = new URLSearchParams(fragment)
  const fromParam = params.get("hsync")
  if (fromParam) return fromParam
  return fragment
}

/** Lay a payload out as positional fields with binary IDs, which keeps the link short. */
function toWire(
  /** Invitation payload to lay out. */
  payload: InvitationPayload,
): WireInvitation {
  const { syncServer } = payload
  return [
    payload.v,
    payload.key,
    payload.prekey,
    payload.familyGroupId,
    payload.kind === "device" ? payload.personalGroupId : null,
    parseAutomergeUrl(payload.registryUrl as AutomergeUrl).binaryDocumentId,
    payload.personName ?? null,
    syncServer?.url ?? null,
    syncServer?.verifyingKey ? parseKeyBytes(syncServer.verifyingKey) : null,
    syncServer?.serviceName ?? null,
  ]
}

/** Check decoded positional fields and turn them back into a payload. */
function fromWire(
  /** Decoded CBOR value. */
  raw: unknown,
): InvitationPayload {
  // Version 1 links were objects rather than arrays.
  if (!Array.isArray(raw) || raw[0] !== 2) {
    throw new Error("This invitation link is from an older version. Create a new one.")
  }
  const [, key, prekey, familyGroupId, personalGroupId, registryId, personName, ...server] = raw
  const syncServer = parseSyncServer(server)
  const shared = {
    v: 2 as const,
    key: expectBytes(key, "key", 32),
    prekey: expectBytes(prekey, "prekey", 64),
    familyGroupId: expectBytes(familyGroupId, "familyGroupId", 32),
    registryUrl: stringifyAutomergeUrl(expectBytes(registryId, "registryId") as BinaryDocumentId),
    ...(syncServer ? { syncServer } : {}),
    ...(typeof personName === "string" ? { personName } : {}),
  }
  if (personalGroupId === null) return { ...shared, kind: "person" }
  return {
    ...shared,
    kind: "device",
    personalGroupId: expectBytes(personalGroupId, "personalGroupId", 32),
  }
}

/** Read the sync server's URL, verifying key and service name. */
function parseSyncServer(
  /** The last three positional fields. */
  [url, verifyingKey, serviceName]: unknown[],
): SyncServerConfig | undefined {
  if (url === null || url === undefined) return undefined
  if (typeof url !== "string") throw new Error("Invalid syncServer in invitation payload")
  return {
    url,
    ...(verifyingKey
      ? { verifyingKey: bytesToBase64Url(expectBytes(verifyingKey, "verifyingKey", 32)) }
      : {}),
    ...(typeof serviceName === "string" ? { serviceName } : {}),
  }
}

function expectBytes(value: unknown, field: string, exactLength?: number): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error(`Invalid invitation field "${field}": expected Uint8Array`)
  }
  if (exactLength !== undefined && value.byteLength !== exactLength) {
    throw new Error(
      `Invalid invitation field "${field}": expected ${exactLength} bytes, got ${value.byteLength}`,
    )
  }
  return new Uint8Array(value)
}

/** Positional layout of an encoded invitation. */
type WireInvitation = [
  version: number,
  key: Uint8Array,
  prekey: Uint8Array,
  familyGroupId: Uint8Array,
  /** Set for a device link, null for a person invitation. */
  personalGroupId: Uint8Array | null,
  registryId: Uint8Array,
  personName: string | null,
  serverUrl: string | null,
  serverKey: Uint8Array | null,
  serverServiceName: string | null,
]
