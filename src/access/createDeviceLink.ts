import { CiphertextStore, GroupId, Keyhive, MemberedId, Power, Signer } from "@keyhive/keyhive/slim"
import { base64UrlToBytes, bytesToBase64Url } from "./encoding.js"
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
    v: 1,
    kind: "device",
    key: ephemeral.signingKey,
    archive: ephemeral.archive,
    prekeys: ephemeral.prekeys,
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

/** Create a fresh one-time Ed25519 key + Keyhive contact card, archive, and prekey secrets. */
export async function mintEphemeralKeyhiveIdentity() {
  const signingKey = crypto.getRandomValues(new Uint8Array(32))
  const signer = Signer.memorySignerFromBytes(signingKey)
  const verifyingKey = new Uint8Array(signer.verifyingKey)
  const store = CiphertextStore.newInMemory()
  const keyhive = await Keyhive.init(signer, store, () => {})
  try {
    const contactCard = await keyhive.contactCard()
    const archiveObj = await keyhive.toArchive()
    const archive = archiveObj.toBytes()
    archiveObj.free()
    const prekeys = await keyhive.exportPrekeySecrets()
    return {
      signingKey,
      verifyingKey,
      contactCard,
      archive,
      prekeys,
    }
  } finally {
    keyhive.free()
  }
}
