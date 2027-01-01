import { Repo, type AutomergeUrl } from "@automerge/automerge-repo"
import { Identifier, Power } from "@keyhive/keyhive/slim"
import { afterEach, describe, expect, it } from "vitest"
import {
  base64UrlToBytes,
  bootstrapIdentity,
  createDeviceLink,
  createPersonInvitation,
  decodeInvitationLink,
  documentIdFromUrl,
  grantGroupAccessToDoc,
  initWasm,
  parseKeyBytes,
  redeemInvitation,
  revokeInvitationKey,
  waitForCondition,
  waitForDocReady,
  type KeyhiveRepo,
} from "../index.js"
import { MemoryStorageAdapter } from "../../storage/MemoryStorageAdapter.js"
import { connectBackendsDirect } from "../../transport/PairedTransport.js"
import { KeyhiveBackend } from "../../upstream/index.js"

initWasm()

interface NoteDoc {
  text: string
}

async function createDevice() {
  const storage = new MemoryStorageAdapter()
  const backend = await KeyhiveBackend.load({
    storage,
    syncIntervalMs: 100,
    syncTimeoutMilliseconds: 2000,
  })
  const repo: KeyhiveRepo = new Repo({ backend })
  const verifyingKey = backend.signer().verifyingKey()
  return { storage, backend, repo, verifyingKey }
}

describe("Keyhive access model (device links and person invitations)", () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  async function spawnDevice() {
    const dev = await createDevice()
    cleanups.push(async () => {
      await dev.repo.shutdown()
    })
    return dev
  }

  it("enrolls a second device via a one-time device link and revokes the link key", async () => {
    const herbMac = await spawnDevice()
    const herbIdentity = await bootstrapIdentity({
      repo: herbMac.repo,
      backend: herbMac.backend,
      initialRegistryDoc: { version: 1, apps: {} },
      personName: "Herb",
      deviceName: "Mac",
    })

    // Herb creates both a private doc and a family doc BEFORE enrolling his second device.
    const privateDoc = await herbMac.repo.create<NoteDoc>({ text: "herb secret" })
    await grantGroupAccessToDoc(privateDoc, base64UrlToBytes(herbIdentity.personalGroupId))

    const familyDoc = await herbMac.repo.create<NoteDoc>({ text: "family note" })
    await grantGroupAccessToDoc(familyDoc, base64UrlToBytes(herbIdentity.familyGroupId))
    await herbMac.backend.flush()

    // Herb creates a one-time device link.
    const { link, inviteId } = await createDeviceLink({
      backend: herbMac.backend,
      identity: herbIdentity,
      baseUrl: "https://watchlist.herbcaudill.com/join",
    })
    expect(link.startsWith("https://watchlist.herbcaudill.com/join#hsync=")).toBe(true)
    const decoded = decodeInvitationLink(link)
    expect(decoded.kind).toBe("device")

    // Herb's second device (mini) redeems the link.
    const herbMini = await spawnDevice()
    const conn = await connectBackendsDirect(
      { backend: herbMini.backend, verifyingKey: herbMini.verifyingKey },
      { backend: herbMac.backend, verifyingKey: herbMac.verifyingKey },
    )
    cleanups.push(conn.disconnect)

    const { identity: miniIdentity } = await redeemInvitation({
      link,
      deviceBackend: herbMini.backend,
      deviceVerifyingKey: herbMini.verifyingKey,
      deviceName: "mini",
      connectInviteBackend: async (inviteBackend, inviteKey) => {
        const c = await connectBackendsDirect(
          { backend: inviteBackend, verifyingKey: inviteKey },
          { backend: herbMac.backend, verifyingKey: herbMac.verifyingKey },
        )
        return c.disconnect
      },
    })

    expect(miniIdentity.personalGroupId).toBe(herbIdentity.personalGroupId)
    expect(miniIdentity.familyGroupId).toBe(herbIdentity.familyGroupId)
    expect(miniIdentity.registryUrl).toBe(herbIdentity.registryUrl)

    // mini can read both the existing private doc and the family doc.
    const miniPrivate = await waitForDocReady<NoteDoc>(herbMini.repo, privateDoc.url)
    expect(miniPrivate.doc()?.text).toBe("herb secret")

    const miniFamily = await waitForDocReady<NoteDoc>(herbMini.repo, familyDoc.url)
    expect(miniFamily.doc()?.text).toBe("family note")

    // Edits on mini sync back to Mac.
    miniPrivate.change(doc => {
      doc.text = "updated from mini"
    })
    await waitForCondition(() => privateDoc.doc()?.text === "updated from mini", {
      backends: [herbMini.backend, herbMac.backend],
      label: "private edit sync",
    })

    // Once Mac observes mini in the personal group, Mac revokes the one-time invite key
    // (re-delegating mini directly under Mac).
    const miniKeyhiveId = new Identifier(herbMini.backend.keyhive().id.toBytes())
    await waitForCondition(
      async () =>
        !!(await herbMac.backend
          .keyhive()
          .accessForDoc(miniKeyhiveId, documentIdFromUrl(privateDoc.url))),
      { backends: [herbMini.backend, herbMac.backend], label: "Mac learns mini membership" },
    )
    await revokeInvitationKey(herbMac.backend, inviteId, herbIdentity.personalGroupId)

    // mini still has full Admin access and edits continue syncing after invite revocation.
    miniPrivate.change(doc => {
      doc.text = "after revocation"
    })
    await waitForCondition(() => privateDoc.doc()?.text === "after revocation", {
      backends: [herbMini.backend, herbMac.backend],
      label: "edit sync after invite revocation",
    })

    // A third device trying to reuse the exact same one-time link MUST fail.
    const intruder = await spawnDevice()
    await expect(
      redeemInvitation({
        link,
        deviceBackend: intruder.backend,
        deviceVerifyingKey: intruder.verifyingKey,
        timeoutMs: 3000,
        connectInviteBackend: async (inviteBackend, inviteKey) => {
          const c = await connectBackendsDirect(
            { backend: inviteBackend, verifyingKey: inviteKey },
            { backend: herbMac.backend, verifyingKey: herbMac.verifyingKey },
          )
          return c.disconnect
        },
      }),
    ).rejects.toThrow()
  }, 45_000)

  it("keeps invitation links short enough to scan as a QR code", async () => {
    const herbMac = await spawnDevice()
    const serverKey = "9a".repeat(32)
    const identity = await bootstrapIdentity({
      repo: herbMac.repo,
      backend: herbMac.backend,
      initialRegistryDoc: { version: 1, apps: {} },
      personName: "Herb",
      syncServer: { url: "wss://sync.herbcaudill.com", verifyingKey: serverKey },
    })
    const options = {
      backend: herbMac.backend,
      identity,
      baseUrl: "https://watchlist.herbcaudill.com/movies/watchlist",
    }

    const device = await createDeviceLink(options)
    const person = await createPersonInvitation({ ...options, personName: "Lynne" })

    // 450 characters is a version 15 QR code, which a phone reads easily off a screen.
    expect(device.link.length).toBeLessThan(450)
    expect(person.link.length).toBeLessThan(450)

    const decodedDevice = decodeInvitationLink(device.link)
    expect(decodedDevice).toMatchObject({
      kind: "device",
      registryUrl: identity.registryUrl,
      personName: "Herb",
      syncServer: { url: "wss://sync.herbcaudill.com" },
    })
    expect(parseKeyBytes(decodedDevice.syncServer!.verifyingKey!)).toEqual(parseKeyBytes(serverKey))
    expect(decodeInvitationLink(person.link)).toMatchObject({
      kind: "person",
      registryUrl: identity.registryUrl,
      personName: "Lynne",
    })
  })

  it("invites a second person with an isolated personal group and shared family group", async () => {
    const herbMac = await spawnDevice()
    const herbIdentity = await bootstrapIdentity({
      repo: herbMac.repo,
      backend: herbMac.backend,
      initialRegistryDoc: { version: 1, apps: {} },
      personName: "Herb",
    })

    const herbPrivate = await herbMac.repo.create<NoteDoc>({ text: "herb only" })
    await grantGroupAccessToDoc(herbPrivate, base64UrlToBytes(herbIdentity.personalGroupId))

    const familyDoc = await herbMac.repo.create<NoteDoc>({ text: "shared movie list" })
    await grantGroupAccessToDoc(familyDoc, base64UrlToBytes(herbIdentity.familyGroupId))
    await herbMac.backend.flush()

    // Herb creates a person invitation for Lynne.
    const { link, inviteId } = await createPersonInvitation({
      backend: herbMac.backend,
      identity: herbIdentity,
      personName: "Lynne",
    })

    // Lynne redeems the person invitation on her first device.
    const lynnePhone = await spawnDevice()
    const conn = await connectBackendsDirect(
      { backend: lynnePhone.backend, verifyingKey: lynnePhone.verifyingKey },
      { backend: herbMac.backend, verifyingKey: herbMac.verifyingKey },
    )
    cleanups.push(conn.disconnect)

    const { identity: lynneIdentity } = await redeemInvitation({
      link,
      deviceBackend: lynnePhone.backend,
      deviceVerifyingKey: lynnePhone.verifyingKey,
      connectInviteBackend: async (inviteBackend, inviteKey) => {
        const c = await connectBackendsDirect(
          { backend: inviteBackend, verifyingKey: inviteKey },
          { backend: herbMac.backend, verifyingKey: herbMac.verifyingKey },
        )
        return c.disconnect
      },
    })

    // Lynne gets her OWN personal group, distinct from Herb's, and shares the family group.
    expect(lynneIdentity.personalGroupId).not.toBe(herbIdentity.personalGroupId)
    expect(lynneIdentity.familyGroupId).toBe(herbIdentity.familyGroupId)
    expect(lynneIdentity.registryUrl).toBe(herbIdentity.registryUrl)

    // Lynne CAN read and edit the family doc.
    const lynneFamily = await waitForDocReady<NoteDoc>(lynnePhone.repo, familyDoc.url)
    expect(lynneFamily.doc()?.text).toBe("shared movie list")

    lynneFamily.change(doc => {
      doc.text = "shared movie list + Dune"
    })
    await waitForCondition(() => familyDoc.doc()?.text === "shared movie list + Dune", {
      backends: [lynnePhone.backend, herbMac.backend],
      label: "family edit from Lynne",
    })

    // Herb revokes the one-time person invitation key once Lynne's personal group is in family.
    const lynneKeyhiveId = new Identifier(lynnePhone.backend.keyhive().id.toBytes())
    await waitForCondition(
      async () =>
        !!(await herbMac.backend
          .keyhive()
          .accessForDoc(lynneKeyhiveId, documentIdFromUrl(familyDoc.url))),
      { backends: [lynnePhone.backend, herbMac.backend], label: "Herb learns Lynne membership" },
    )
    await revokeInvitationKey(herbMac.backend, inviteId, herbIdentity.familyGroupId)

    // Lynne CANNOT access Herb's private doc (no Keyhive access!).
    const lynneAccessToHerbPrivate = await lynnePhone.backend
      .keyhive()
      .accessForDoc(lynneKeyhiveId, documentIdFromUrl(herbPrivate.url))
    expect(lynneAccessToHerbPrivate).toBeUndefined()

    // Lynne creates her own private doc; Herb CANNOT access it.
    const lynnePrivate = await lynnePhone.repo.create<NoteDoc>({ text: "lynne only" })
    await grantGroupAccessToDoc(
      lynnePrivate,
      base64UrlToBytes(lynneIdentity.personalGroupId),
      Power.admin(),
    )
    await lynnePhone.backend.flush()

    const herbKeyhiveId = new Identifier(herbMac.backend.keyhive().id.toBytes())
    const herbAccessToLynnePrivate = await herbMac.backend
      .keyhive()
      .accessForDoc(herbKeyhiveId, documentIdFromUrl(lynnePrivate.url))
    expect(herbAccessToLynnePrivate).toBeUndefined()

    // Lynne enrolls her own second device (iPad) via a device link!
    const { link: lynneDeviceLink } = await createDeviceLink({
      backend: lynnePhone.backend,
      identity: lynneIdentity,
    })

    const lynneIpad = await spawnDevice()
    const lynneConn = await connectBackendsDirect(
      { backend: lynneIpad.backend, verifyingKey: lynneIpad.verifyingKey },
      { backend: lynnePhone.backend, verifyingKey: lynnePhone.verifyingKey },
    )
    cleanups.push(lynneConn.disconnect)

    const { identity: ipadIdentity } = await redeemInvitation({
      link: lynneDeviceLink,
      deviceBackend: lynneIpad.backend,
      deviceVerifyingKey: lynneIpad.verifyingKey,
      connectInviteBackend: async (inviteBackend, inviteKey) => {
        const c = await connectBackendsDirect(
          { backend: inviteBackend, verifyingKey: inviteKey },
          { backend: lynnePhone.backend, verifyingKey: lynnePhone.verifyingKey },
        )
        return c.disconnect
      },
    })
    expect(ipadIdentity.personalGroupId).toBe(lynneIdentity.personalGroupId)

    // Lynne's iPad automatically reaches BOTH Lynne's private doc AND the family doc!
    const ipadPrivate = await waitForDocReady<NoteDoc>(
      lynneIpad.repo,
      lynnePrivate.url as AutomergeUrl,
    )
    expect(ipadPrivate.doc()?.text).toBe("lynne only")

    const ipadFamily = await waitForDocReady<NoteDoc>(lynneIpad.repo, familyDoc.url)
    expect(ipadFamily.doc()?.text).toBe("shared movie list + Dune")
  }, 45_000)
})
