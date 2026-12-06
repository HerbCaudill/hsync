/** Who a collection is for: one person's devices or the family group. */
export type Audience = "private" | "family"

/** Connection settings for a Subduction sync server. */
export interface SyncServerConfig {
  /** WebSocket URL of the Subduction sync server (e.g. `wss://sync.herbcaudill.com`). */
  url: string
  /** 32-byte Ed25519 verifying key of the sync server (hex or base64url) for Relay grants. */
  verifyingKey?: string
  /** Optional discovery service name if different from the URL host. */
  serviceName?: string
}

/** Persistent identity and group coordinates stored locally by an enrolled device. */
export interface IdentityConfig {
  /** Base64url-encoded 32-byte Keyhive GroupId for this person's personal group. */
  personalGroupId: string
  /** Base64url-encoded 32-byte Keyhive GroupId for the family group. */
  familyGroupId: string
  /** AutomergeUrl of the well-known Registry document. */
  registryUrl: string
  /** Optional sync server configuration. */
  syncServer?: SyncServerConfig
  /** Optional display name for the person who owns this personal group. */
  personName?: string
  /** Optional display name for this specific device. */
  deviceName?: string
}

/** Decoded payload carried in the fragment of a one-time device link. */
export interface DeviceLinkPayload {
  /** Format version. */
  v: 1
  /** Invitation kind. */
  kind: "device"
  /** 32-byte one-time Ed25519 secret signing key. */
  key: Uint8Array
  /** Serialized initial empty Keyhive archive matching `prekeys`. */
  archive: Uint8Array
  /** Serialized prekey secrets matching the one-time contact card. */
  prekeys: Uint8Array
  /** 32-byte personal group ID to join. */
  personalGroupId: Uint8Array
  /** 32-byte family group ID. */
  familyGroupId: Uint8Array
  /** AutomergeUrl of the Registry document. */
  registryUrl: string
  /** Optional sync server configuration. */
  syncServer?: SyncServerConfig
  /** Optional person name inherited from the inviter. */
  personName?: string
}

/** Decoded payload carried in the fragment of a one-time person invitation. */
export interface PersonInvitationPayload {
  /** Format version. */
  v: 1
  /** Invitation kind. */
  kind: "person"
  /** 32-byte one-time Ed25519 secret signing key. */
  key: Uint8Array
  /** Serialized initial empty Keyhive archive matching `prekeys`. */
  archive: Uint8Array
  /** Serialized prekey secrets matching the one-time contact card. */
  prekeys: Uint8Array
  /** 32-byte family group ID to add the new person's personal group to. */
  familyGroupId: Uint8Array
  /** AutomergeUrl of the Registry document. */
  registryUrl: string
  /** Optional sync server configuration. */
  syncServer?: SyncServerConfig
  /** Optional suggested display name for the invited person. */
  personName?: string
}

/** Either kind of one-time invitation payload. */
export type InvitationPayload = DeviceLinkPayload | PersonInvitationPayload
