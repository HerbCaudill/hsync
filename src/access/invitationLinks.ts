import { decode as decodeCbor, encode as encodeCbor } from "cbor-x"
import { base64UrlToBytes, bytesToBase64Url } from "./encoding.js"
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
  const encodedBytes = new Uint8Array(encodeCbor(payload))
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
  return validatePayload(raw)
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

function validatePayload(raw: unknown): InvitationPayload {
  if (!raw || typeof raw !== "object") throw new Error("Invalid invitation payload: not an object")
  const obj = raw as Record<string, unknown>
  if (obj.v !== 1) throw new Error(`Unsupported invitation payload version: ${String(obj.v)}`)
  if (obj.kind !== "device" && obj.kind !== "person") {
    throw new Error(`Invalid invitation kind: ${String(obj.kind)}`)
  }
  const key = expectBytes(obj.key, "key", 32)
  const archive = expectBytes(obj.archive, "archive")
  const prekeys = expectBytes(obj.prekeys, "prekeys")
  const familyGroupId = expectBytes(obj.familyGroupId, "familyGroupId", 32)
  const registryUrl = expectString(obj.registryUrl, "registryUrl")
  const syncServer = parseSyncServer(obj.syncServer)
  const personName = typeof obj.personName === "string" ? obj.personName : undefined

  if (obj.kind === "device") {
    const personalGroupId = expectBytes(obj.personalGroupId, "personalGroupId", 32)
    return {
      v: 1,
      kind: "device",
      key,
      archive,
      prekeys,
      personalGroupId,
      familyGroupId,
      registryUrl,
      ...(syncServer ? { syncServer } : {}),
      ...(personName ? { personName } : {}),
    }
  }

  return {
    v: 1,
    kind: "person",
    key,
    archive,
    prekeys,
    familyGroupId,
    registryUrl,
    ...(syncServer ? { syncServer } : {}),
    ...(personName ? { personName } : {}),
  }
}

function parseSyncServer(raw: unknown): SyncServerConfig | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== "object") throw new Error("Invalid syncServer in invitation payload")
  const obj = raw as Record<string, unknown>
  const url = expectString(obj.url, "syncServer.url")
  const verifyingKey = typeof obj.verifyingKey === "string" ? obj.verifyingKey : undefined
  const serviceName = typeof obj.serviceName === "string" ? obj.serviceName : undefined
  return {
    url,
    ...(verifyingKey ? { verifyingKey } : {}),
    ...(serviceName ? { serviceName } : {}),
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

function expectString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid invitation field "${field}": expected non-empty string`)
  }
  return value
}
