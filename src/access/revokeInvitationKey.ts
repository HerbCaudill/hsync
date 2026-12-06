import { GroupId, Identifier, MemberedId } from "@keyhive/keyhive/slim"
import { base64UrlToBytes, parseKeyBytes } from "./encoding.js"
import type { KeyhiveBackend } from "../upstream/index.js"

/**
 * Cryptographically revoke a one-time invitation key from its target group while
 * retaining all other members (re-delegating them directly from this admin device).
 *
 * Must be called by an enrolled admin whose authority over the group does NOT
 * descend from the invitation key being revoked (e.g. the inviter or any peer
 * that was already a member of the group).
 */
export async function revokeInvitationKey(
  /** Enrolled admin device's KeyhiveBackend. */
  backend: KeyhiveBackend,
  /** 32-byte verifying key of the one-time invitation identity (or encoded hex/base64url). */
  inviteVerifyingKey: Uint8Array | string,
  /** Base64url-encoded 32-byte GroupId of the personal or family group. */
  groupId: string,
): Promise<void> {
  const inviteBytes =
    typeof inviteVerifyingKey === "string" ? parseKeyBytes(inviteVerifyingKey) : inviteVerifyingKey
  const groupBytes = base64UrlToBytes(groupId)
  const inviteIdentifier = new Identifier(inviteBytes)
  const keyhiveGroupId = new GroupId(groupBytes)
  const membered = MemberedId.group(keyhiveGroupId)
  try {
    await backend.keyhive().revokeMember(inviteIdentifier, true, membered)
  } finally {
    inviteIdentifier.free()
    membered.free()
    keyhiveGroupId.free()
  }
  backend.syncKeyhive()
}
