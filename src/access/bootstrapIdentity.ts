import { Identifier, MemberedId, Power } from "@keyhive/keyhive/slim"
import { bytesToBase64Url } from "./encoding.js"
import { grantGroupAccessToDoc, type KeyhiveRepo } from "./groupHelpers.js"
import type { IdentityConfig, SyncServerConfig } from "./types.js"
import type { KeyhiveBackend } from "../upstream/index.js"

/** Options for bootstrapping the very first device of a personal + family Keyhive hierarchy. */
export interface BootstrapIdentityOptions {
  /** Keyhive-backed Repo on the first device. */
  repo: KeyhiveRepo
  /** Underlying KeyhiveBackend on the first device. */
  backend: KeyhiveBackend
  /** Initial Registry document payload. */
  initialRegistryDoc: Record<string, unknown>
  /** Optional sync server configuration. */
  syncServer?: SyncServerConfig
  /** Optional display name for the first person (e.g. "Herb"). */
  personName?: string
  /** Optional display name for this first device (e.g. "MacBook Pro"). */
  deviceName?: string
}

/** Bootstrap a new personal group, family group, and Registry document on the first device. */
export async function bootstrapIdentity(
  /** Bootstrap parameters. */
  options: BootstrapIdentityOptions,
): Promise<IdentityConfig> {
  const local = options.backend.keyhive()

  // Create this person's personal group (owned by this first device).
  const personalGroupId = await local.generateGroup([])
  const personalGroupBytes = personalGroupId.toBytes()
  personalGroupId.free()

  // Create the family group and add this personal group to it as Admin.
  const familyGroupId = await local.generateGroup([])
  const familyGroupBytes = familyGroupId.toBytes()
  const personalIdentifier = new Identifier(personalGroupBytes)
  const familyMembered = MemberedId.group(familyGroupId)
  try {
    await local.addMember(personalIdentifier, familyMembered, Power.admin())
  } finally {
    personalIdentifier.free()
    familyMembered.free()
    familyGroupId.free()
  }

  // Create the well-known Registry document and grant Admin access to the family group.
  const registryHandle = await options.repo.create(options.initialRegistryDoc)
  await grantGroupAccessToDoc(registryHandle, familyGroupBytes, Power.admin())
  await options.backend.flush()
  options.backend.syncKeyhive()

  return {
    personalGroupId: bytesToBase64Url(personalGroupBytes),
    familyGroupId: bytesToBase64Url(familyGroupBytes),
    registryUrl: registryHandle.url,
    ...(options.syncServer ? { syncServer: options.syncServer } : {}),
    ...(options.personName ? { personName: options.personName } : {}),
    ...(options.deviceName ? { deviceName: options.deviceName } : {}),
  }
}
