import { GroupId, MemberedId, Power } from "@keyhive/keyhive/slim"
import { base64UrlToBytes, bytesToBase64Url } from "./encoding.js"
import { mintEphemeralKeyhiveIdentity } from "./createDeviceLink.js"
import { encodeInvitationLink } from "./invitationLinks.js"
import type { IdentityConfig, PersonInvitationPayload } from "./types.js"
import type { KeyhiveBackend } from "../upstream/index.js"

/** Options for creating a one-time person invitation. */
export interface CreatePersonInvitationOptions {
  /** Inviter's KeyhiveBackend. */
  backend: KeyhiveBackend
  /** Inviter's identity configuration. */
  identity: IdentityConfig
  /** Optional name for the invited person (e.g. "Lynne"). */
  personName?: string
  /** Optional app base URL for the link (defaults to `hsync://join`). */
  baseUrl?: string
}

/** Result of creating a one-time person invitation. */
export interface CreatedPersonInvitation {
  /** Shareable invitation URL with secret key in the `#hsync=...` fragment. */
  link: string
  /** Base64url-encoded 32-byte verifying key identifying this one-time invitation. */
  inviteId: string
  /** Decoded payload for programmatic inspection or testing. */
  payload: PersonInvitationPayload
}

/** Mint a one-time invitation key, add it to the family group, and return a person invitation. */
export async function createPersonInvitation(
  /** Person invitation creation options. */
  options: CreatePersonInvitationOptions,
): Promise<CreatedPersonInvitation> {
  const ephemeral = await mintEphemeralKeyhiveIdentity()
  const familyGroupBytes = base64UrlToBytes(options.identity.familyGroupId)

  const local = options.backend.keyhive()
  const familyGroupId = new GroupId(familyGroupBytes)
  const membered = MemberedId.group(familyGroupId)
  try {
    await local.receiveContactCard(ephemeral.contactCard)
    await local.addMember(ephemeral.contactCard.id, membered, Power.admin())
  } finally {
    ephemeral.contactCard.free()
    membered.free()
    familyGroupId.free()
  }

  options.backend.syncKeyhive()

  const payload: PersonInvitationPayload = {
    v: 1,
    kind: "person",
    key: ephemeral.signingKey,
    archive: ephemeral.archive,
    prekeys: ephemeral.prekeys,
    familyGroupId: familyGroupBytes,
    registryUrl: options.identity.registryUrl,
    ...(options.identity.syncServer ? { syncServer: options.identity.syncServer } : {}),
    ...(options.personName ? { personName: options.personName } : {}),
  }

  return {
    link: encodeInvitationLink(payload, options.baseUrl),
    inviteId: bytesToBase64Url(ephemeral.verifyingKey),
    payload,
  }
}
