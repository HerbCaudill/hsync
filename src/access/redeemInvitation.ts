import { GroupId, Identifier, MemberedId, Power } from "@keyhive/keyhive/slim"
import { bytesToBase64Url, parseKeyBytes } from "./encoding.js"
import {
  documentIdFromUrl,
  hasKeyhiveDocument,
  hasKeyhiveGroup,
  waitForCondition,
} from "./groupHelpers.js"
import { decodeInvitationLink } from "./invitationLinks.js"
import type { IdentityConfig, SyncServerConfig } from "./types.js"
import { MemoryStorageAdapter } from "../storage/MemoryStorageAdapter.js"
import { connectBackendsDirect, verifyingKeyFromSigningKey } from "../transport/PairedTransport.js"
import { WebSocketNetworkAdapter } from "../transport/WebSocketTransport.js"
import { KeyhiveBackend, type SubductionNetworkAdapterInterface } from "../upstream/index.js"

const PREKEY_SECRETS_KEY = "keyhive/prekey-secrets"
const SIGNING_KEY = "keyhive/signing-key"

/** Options for redeeming a one-time device link or person invitation. */
export interface RedeemInvitationOptions {
  /** Invitation URL, fragment, or bare token. */
  link: string
  /** The new device's permanent KeyhiveBackend. */
  deviceBackend: KeyhiveBackend
  /** The new device's 32-byte verifying key. */
  deviceVerifyingKey: Uint8Array
  /** Optional display name for this device. */
  deviceName?: string
  /** Optional display name override for the person. */
  personName?: string
  /** Optional sync server override if the link did not include one. */
  syncServer?: SyncServerConfig
  /** Optional extra hook to connect the temporary invite backend (e.g. direct test peer). */
  connectInviteBackend?: (
    inviteBackend: KeyhiveBackend,
    inviteVerifyingKey: Uint8Array,
  ) => Promise<(() => Promise<void>) | void>
  /** Maximum time to wait for sync steps in milliseconds (default 20000). */
  timeoutMs?: number
}

/** Result of redeeming a one-time invitation link. */
export interface RedeemedInvitation {
  /** Persistent identity config to save on the newly enrolled device. */
  identity: IdentityConfig
  /** Base64url-encoded 32-byte verifying key of the one-time invitation key that was redeemed. */
  inviteId: string
  /** Invitation kind that was redeemed. */
  kind: "device" | "person"
}

/** Redeem a one-time device link or person invitation on a new device. */
export async function redeemInvitation(
  /** Redemption options. */
  options: RedeemInvitationOptions,
): Promise<RedeemedInvitation> {
  const payload = decodeInvitationLink(options.link)
  const syncServer = options.syncServer ?? payload.syncServer
  const timeoutMs = options.timeoutMs ?? 20_000

  // Pre-seed ephemeral storage with the one-time key and its prekey secret. Keyhive rebuilds the
  // rest of the identity from the key, and accepts the prekey as a one-entry export.
  const inviteStorage = new MemoryStorageAdapter()
  await inviteStorage.saveBatch([
    [SIGNING_KEY, payload.key],
    [PREKEY_SECRETS_KEY, new Uint8Array([1, ...payload.prekey])],
  ])

  const relays: Uint8Array[] = []
  const network: SubductionNetworkAdapterInterface[] = []
  let wsAdapter: WebSocketNetworkAdapter | undefined

  if (syncServer) {
    if (syncServer.verifyingKey) relays.push(parseKeyBytes(syncServer.verifyingKey))
    wsAdapter = new WebSocketNetworkAdapter(
      syncServer.serviceName
        ? { url: syncServer.url, serviceName: syncServer.serviceName }
        : syncServer.url,
    )
    network.push(wsAdapter)
  }

  const inviteBackend = await KeyhiveBackend.load({
    storage: inviteStorage,
    relays,
    network,
    syncIntervalMs: 100,
  })
  const inviteVerifyingKey = verifyingKeyFromSigningKey(payload.key)
  const inviteId = bytesToBase64Url(inviteVerifyingKey)
  let disconnectHook: (() => Promise<void>) | void = undefined
  let directLink: { disconnect: () => Promise<void> } | undefined

  try {
    if (wsAdapter) await waitForConnection(wsAdapter, timeoutMs)
    if (options.connectInviteBackend) {
      disconnectHook = await options.connectInviteBackend(inviteBackend, inviteVerifyingKey)
    }

    const targetGroupBytes =
      payload.kind === "device" ? payload.personalGroupId : payload.familyGroupId

    // Wait until the invite key has synced its group membership and the Registry doc metadata.
    await waitForCondition(
      async () =>
        (await hasKeyhiveGroup(inviteBackend, targetGroupBytes)) &&
        (await hasKeyhiveDocument(inviteBackend, payload.registryUrl)),
      {
        timeoutMs,
        intervalMs: 100,
        label: "invitation keyhive state",
        backends: [inviteBackend],
      },
    )

    // Verify the one-time invite key still has active Admin access (not already revoked).
    const inviteLocal = inviteBackend.keyhive()
    const inviteAccess = await inviteLocal.accessForDoc(
      new Identifier(inviteLocal.id.toBytes()),
      documentIdFromUrl(payload.registryUrl),
    )
    if (!inviteAccess) {
      throw new Error("Invitation link has already been used or revoked")
    }

    // Bridge inviteBackend <-> deviceBackend locally so ops & CGKA keys exchange directly.
    directLink = await connectBackendsDirect(
      { backend: inviteBackend, verifyingKey: inviteVerifyingKey },
      { backend: options.deviceBackend, verifyingKey: options.deviceVerifyingKey },
    )

    const deviceLocal = options.deviceBackend.keyhive()
    let finalPersonalGroupBytes: Uint8Array

    if (payload.kind === "device") {
      finalPersonalGroupBytes = payload.personalGroupId
      const deviceCard = await deviceLocal.contactCard()
      const personalGroupId = new GroupId(payload.personalGroupId)
      const personalMembered = MemberedId.group(personalGroupId)
      try {
        await inviteLocal.receiveContactCard(deviceCard)
        await inviteLocal.addMember(deviceCard.id, personalMembered, Power.admin())
      } finally {
        deviceCard.free()
        personalMembered.free()
        personalGroupId.free()
      }

      // Wait until deviceBackend has received all docs reachable by the invite key
      // (personal group, family group, Registry, and existing private/family collections).
      const expectedDocCount = (await inviteLocal.reachableDocs()).length
      await waitForCondition(
        async () =>
          (await hasKeyhiveGroup(options.deviceBackend, payload.personalGroupId)) &&
          (await hasKeyhiveGroup(options.deviceBackend, payload.familyGroupId)) &&
          (await hasKeyhiveDocument(options.deviceBackend, payload.registryUrl)) &&
          (await deviceLocal.reachableDocs()).length >= expectedDocCount,
        {
          timeoutMs,
          intervalMs: 100,
          label: "new device group membership and reachable documents",
          backends: [inviteBackend, options.deviceBackend],
        },
      )
    } else {
      // Person invitation: create a brand-new personal group owned solely by this new person.
      const newPersonalGroupId = await deviceLocal.generateGroup([])
      finalPersonalGroupBytes = newPersonalGroupId.toBytes()
      newPersonalGroupId.free()

      // Briefly grant the invite key Relay on the empty personal group so Keyhive sync
      // discloses the group's existence to inviteBackend; immediately revoked below.
      const inviteCard = await inviteLocal.getExistingContactCard()
      const tempGroupId = new GroupId(finalPersonalGroupBytes)
      const tempMembered = MemberedId.group(tempGroupId)
      try {
        await deviceLocal.receiveContactCard(inviteCard)
        await deviceLocal.addMember(inviteCard.id, tempMembered, Power.relay())
      } finally {
        inviteCard.free()
        tempMembered.free()
        tempGroupId.free()
      }

      await waitForCondition(() => hasKeyhiveGroup(inviteBackend, finalPersonalGroupBytes), {
        timeoutMs,
        intervalMs: 100,
        label: "new personal group arrival at invite key",
        backends: [options.deviceBackend, inviteBackend],
      })

      const personalIdentifier = new Identifier(finalPersonalGroupBytes)
      const familyGroupId = new GroupId(payload.familyGroupId)
      const familyMembered = MemberedId.group(familyGroupId)
      try {
        await inviteLocal.addMember(personalIdentifier, familyMembered, Power.admin())
      } finally {
        personalIdentifier.free()
        familyMembered.free()
        familyGroupId.free()
      }

      // Wait until deviceBackend has received familyGroup and all family-reachable documents.
      const expectedDocCount = (await inviteLocal.reachableDocs()).length
      await waitForCondition(
        async () =>
          (await hasKeyhiveGroup(options.deviceBackend, payload.familyGroupId)) &&
          (await hasKeyhiveDocument(options.deviceBackend, payload.registryUrl)) &&
          (await deviceLocal.reachableDocs()).length >= expectedDocCount,
        {
          timeoutMs,
          intervalMs: 100,
          label: "new person family membership and reachable documents",
          backends: [inviteBackend, options.deviceBackend],
        },
      )

      // Immediately revoke the invite key from the new person's private personal group.
      // Because deviceBackend is the founder of newPersonalGroup, this cleanly leaves
      // newPersonalGroup 100% private to this person.
      const inviteIdentifier = new Identifier(inviteLocal.id.toBytes())
      const revokeGroupId = new GroupId(finalPersonalGroupBytes)
      const revokeMembered = MemberedId.group(revokeGroupId)
      try {
        await deviceLocal.revokeMember(inviteIdentifier, true, revokeMembered)
      } finally {
        inviteIdentifier.free()
        revokeMembered.free()
        revokeGroupId.free()
      }
    }

    // Push the new membership out to any connected peers/relay.
    options.deviceBackend.syncKeyhive()
    await options.deviceBackend.flush()

    const personName = options.personName ?? payload.personName
    return {
      identity: {
        personalGroupId: bytesToBase64Url(finalPersonalGroupBytes),
        familyGroupId: bytesToBase64Url(payload.familyGroupId),
        registryUrl: payload.registryUrl,
        ...(syncServer ? { syncServer } : {}),
        ...(personName ? { personName } : {}),
        ...(options.deviceName ? { deviceName: options.deviceName } : {}),
      },
      inviteId,
      kind: payload.kind,
    }
  } finally {
    if (directLink) await directLink.disconnect()
    if (disconnectHook) await disconnectHook()
    await inviteBackend.close()
  }
}

/** Wait for a connection to the sync server, which otherwise retries forever without giving up. */
async function waitForConnection(
  /** Adapter for the sync server. */
  adapter: WebSocketNetworkAdapter,
  /** How long to wait, in milliseconds. */
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `Couldn't reach the sync server at ${adapter.url}. Check your connection and try again.`,
        ),
      )
    }, timeoutMs)
  })
  try {
    await Promise.race([adapter.connected(), timeout])
  } finally {
    clearTimeout(timer)
  }
}
