import { CiphertextStore, GroupId, Keyhive, MemberedId, Power, Signer } from "@keyhive/keyhive/slim"
import { base64UrlToBytes, bytesToBase64Url, bytesToHex } from "./encoding.js"
import { encodeInvitationLink } from "./invitationLinks.js"
import type { DeviceLinkPayload, IdentityConfig } from "./types.js"
import type { KeyhiveBackend } from "../upstream/index.js"

/** Options for creating a one-time device link. */
export interface CreateDeviceLinkOptions {
  /** Inviter's KeyhiveBackend. */
  backend: KeyhiveBackend
  /** Inviter's identity configuration. */
  identity: IdentityConfig
  /** Optional app base URL for the link (defaults to `hsync://join`). */
  baseUrl?: string
}

/** Result of creating a one-time device link. */
export interface CreatedInvitation {
  /** Shareable invitation URL with secret key in the `#hsync=...` fragment. */
  link: string
  /** Base64url-encoded 32-byte verifying key identifying this one-time invitation. */
  inviteId: string
  /** Decoded payload for programmatic inspection or testing. */
  payload: DeviceLinkPayload
}

/** Mint a one-time invitation key, add it to the personal group, and return a device link. */
export async function createDeviceLink(
  /** Device link creation options. */
  options: CreateDeviceLinkOptions,
): Promise<CreatedInvitation> {
  const ephemeral = await mintEphemeralKeyhiveIdentity()
  const personalGroupBytes = base64UrlToBytes(options.identity.personalGroupId)
  const familyGroupBytes = base64UrlToBytes(options.identity.familyGroupId)

  const local = options.backend.keyhive()
  const personalGroupId = new GroupId(personalGroupBytes)
  const membered = MemberedId.group(personalGroupId)
  try {
    await local.receiveContactCard(ephemeral.contactCard)
    await local.addMember(ephemeral.contactCard.id, membered, Power.admin())
  } finally {
    ephemeral.contactCard.free()
    membered.free()
    personalGroupId.free()
  }

  options.backend.syncKeyhive()

  const payload: DeviceLinkPayload = {
    v: 2,
    kind: "device",
    key: ephemeral.signingKey,
    prekey: ephemeral.prekey,
    personalGroupId: personalGroupBytes,
    familyGroupId: familyGroupBytes,
    registryUrl: options.identity.registryUrl,
    ...(options.identity.syncServer ? { syncServer: options.identity.syncServer } : {}),
    ...(options.identity.personName ? { personName: options.identity.personName } : {}),
  }

  return {
    link: encodeInvitationLink(payload, options.baseUrl),
    inviteId: bytesToBase64Url(ephemeral.verifyingKey),
    payload,
  }
}

/** Create a fresh one-time Ed25519 key and a Keyhive contact card with the one prekey secret that card needs. */
export async function mintEphemeralKeyhiveIdentity() {
  const signingKey = crypto.getRandomValues(new Uint8Array(32))
  const signer = Signer.memorySignerFromBytes(signingKey)
  const verifyingKey = new Uint8Array(signer.verifyingKey)
  const store = CiphertextStore.newInMemory()
  const keyhive = await Keyhive.init(signer, store, () => {})
  try {
    // Use the existing card: `contactCard()` rotates a prekey, and a rotation names two keys.
    const contactCard = await keyhive.getExistingContactCard()
    const exported = await keyhive.exportPrekeySecrets()
    try {
      const prekey = selectContactCardPrekey(exported, contactCard.toBytes())
      return { signingKey, verifyingKey, contactCard, prekey }
    } finally {
      exported.fill(0)
    }
  } finally {
    keyhive.free()
  }
}

/**
 * Pick the key pair a contact card advertises out of a Keyhive prekey export.
 *
 * A new Keyhive has several prekeys, but the inviter only ever learns the card's, so that is the
 * only one whose secret the link needs.
 */
function selectContactCardPrekey(
  /** Keyhive's prekey export: a count byte, then a 64-byte key pair for each prekey. */
  exported: Uint8Array,
  /** Serialized contact card, which contains its prekey's public half. */
  card: Uint8Array,
): Uint8Array {
  const count = exported[0] ?? 0
  if (exported.byteLength !== 1 + count * PREKEY_PAIR_LENGTH) {
    throw new Error("Unexpected Keyhive prekey export format")
  }
  const cardHex = bytesToHex(card)
  const pairs = Array.from({ length: count }, (_, i) =>
    exported.slice(1 + i * PREKEY_PAIR_LENGTH, 1 + (i + 1) * PREKEY_PAIR_LENGTH),
  ).filter(pair => cardHex.includes(bytesToHex(pair.subarray(0, 32))))
  const [pair] = pairs
  if (!pair || pairs.length > 1) throw new Error("Expected the contact card to name one prekey")
  return pair
}

/** Length of one exported prekey: a 32-byte public key followed by its 32-byte secret. */
const PREKEY_PAIR_LENGTH = 64
