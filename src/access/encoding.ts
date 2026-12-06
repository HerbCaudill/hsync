/** Encode bytes as unpadded base64url. */
export function bytesToBase64Url(
  /** Bytes to encode. */
  bytes: Uint8Array,
): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

/** Decode an unpadded or padded base64url string into bytes. */
export function base64UrlToBytes(
  /** Base64url-encoded string. */
  encoded: string,
): Uint8Array {
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/")
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4))
  const binary = atob(normalized + padding)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Encode bytes as lowercase hex. */
export function bytesToHex(
  /** Bytes to encode. */
  bytes: Uint8Array,
): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0")
  return out
}

/** Decode a hex string into bytes. */
export function hexToBytes(
  /** Hex-encoded string. */
  hex: string,
): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "")
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid hex string: "${hex}"`)
  }
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/** Parse a 32-byte key from either 64-char hex or base64url. */
export function parseKeyBytes(
  /** Encoded 32-byte key string (hex or base64url). */
  value: string,
): Uint8Array {
  const trimmed = value.trim()
  const bytes =
    trimmed.length === 64 && /^[0-9a-fA-F]+$/.test(trimmed)
      ? hexToBytes(trimmed)
      : base64UrlToBytes(trimmed)
  if (bytes.byteLength !== 32) {
    throw new Error(`Expected a 32-byte key, got ${bytes.byteLength} bytes`)
  }
  return bytes
}

/** Encode a UTF-8 string as bytes. */
export function utf8ToBytes(
  /** String to encode. */
  text: string,
): Uint8Array {
  return new TextEncoder().encode(text)
}

/** Decode UTF-8 bytes into a string. */
export function bytesToUtf8(
  /** UTF-8 bytes to decode. */
  bytes: Uint8Array,
): string {
  return new TextDecoder().decode(bytes)
}
