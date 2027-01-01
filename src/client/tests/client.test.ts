import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { waitForCondition } from "../../access/index.js"
import { RecordValidationError } from "../../schema/index.js"
import { MemoryStorageAdapter } from "../../storage/MemoryStorageAdapter.js"
import { connectBackendsDirect } from "../../transport/PairedTransport.js"
import { HsyncClient } from "../index.js"

const WatchItem = Schema.Struct({
  title: Schema.String.pipe(Schema.annotate({ description: "Movie or show title" })),
  year: Schema.optionalKey(Schema.Finite.pipe(Schema.annotate({ description: "Release year" }))),
  watchedBy: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.annotate({ description: "Watched state keyed by person" }),
  ),
}).pipe(Schema.annotate({ title: "WatchItem", description: "Family watchlist entry" }))

type WatchItem = typeof WatchItem.Type

const NoteRecord = Schema.Struct({
  title: Schema.String.pipe(Schema.annotate({ description: "Note title" })),
  body: Schema.String.pipe(Schema.annotate({ description: "Markdown note body" })),
})

type NoteRecord = typeof NoteRecord.Type

describe("HsyncClient end-to-end (Registry, inline & split collections, multi-person)", () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  })

  it("syncs family inline collections, validates generic writes, and isolates private collections", async () => {
    const { client: herbMac } = await HsyncClient.bootstrap({
      storage: new MemoryStorageAdapter(),
      syncIntervalMs: 100,
      personName: "Herb",
      deviceName: "Mac",
    })
    cleanups.push(() => herbMac.close())

    // Register Watchlist (family inline) and Notes (private split).
    const herbWatchlist = await herbMac.defineCollection<WatchItem>({
      appId: "watchlist",
      appName: "Watchlist",
      appDescription: "Movies and shows to watch together",
      name: "items",
      description: "Titles on the watchlist",
      audience: "family",
      storage: "inline",
      schema: WatchItem,
    })

    await herbWatchlist.set("arrival", {
      title: "Arrival",
      year: 2016,
      watchedBy: { herb: true, lynne: false },
    })

    const herbNotes = await herbMac.defineCollection<NoteRecord>({
      appId: "notes",
      appName: "Notes",
      name: "docs",
      audience: "private",
      storage: "split",
      schema: NoteRecord,
    })
    await herbNotes.set("idea-1", { title: "Private Idea", body: "Only Herb should see this." })
    await herbMac.sync()

    // Invite Lynne via a person invitation.
    const personInvite = await herbMac.createPersonInvitation({ personName: "Lynne" })

    const { client: lynnePhone } = await HsyncClient.join({
      link: personInvite.link,
      storage: new MemoryStorageAdapter(),
      syncIntervalMs: 100,
      connectDeviceBackend: async (backend, key) => {
        const c = await connectBackendsDirect(
          { backend, verifyingKey: key },
          { backend: herbMac.backend, verifyingKey: herbMac.backend.signer().verifyingKey() },
        )
        cleanups.push(c.disconnect)
        return undefined
      },
      connectInviteBackend: async (inviteBackend, inviteKey) => {
        const c = await connectBackendsDirect(
          { backend: inviteBackend, verifyingKey: inviteKey },
          { backend: herbMac.backend, verifyingKey: herbMac.backend.signer().verifyingKey() },
        )
        return c.disconnect
      },
    })
    cleanups.push(() => lynnePhone.close())

    // Lynne discovers apps generically through the Registry — no app code needed.
    expect(lynnePhone.listApps().map(a => a.id)).toEqual(["notes", "watchlist"])

    // Lynne opens watchlist.items and reads Arrival.
    const lynneWatchlist = await lynnePhone.openCollection("watchlist", "items")
    expect(await lynneWatchlist.get("arrival")).toEqual({
      title: "Arrival",
      year: 2016,
      watchedBy: { herb: true, lynne: false },
    })

    // Invalid generic writes are rejected against the registered JSON Schema.
    await expect(lynneWatchlist.create({ year: 2024 })).rejects.toThrow(RecordValidationError)

    // Lynne patches Arrival as watched and adds Dune.
    await lynneWatchlist.patch("arrival", { watchedBy: { herb: true, lynne: true } })
    await lynneWatchlist.set("dune", {
      title: "Dune",
      year: 2021,
      watchedBy: { herb: false, lynne: true },
    })

    await waitForCondition(
      async () => {
        const items = await herbWatchlist.list({ where: { "watchedBy.lynne": true } })
        return items.length === 2
      },
      { backends: [lynnePhone.backend, herbMac.backend], label: "watchlist sync to Herb" },
    )

    // Lynne opening the private `notes.docs` collection gets her OWN private root doc,
    // NOT Herb's private notes!
    const lynneNotes = await lynnePhone.openCollection("notes", "docs")
    expect(await lynneNotes.list()).toEqual([])
    await lynneNotes.set("lynne-1", { title: "Lynne Private", body: "Hidden from Herb" })
    expect(await herbNotes.list()).toHaveLength(1)
    expect((await herbNotes.get("idea-1"))?.title).toBe("Private Idea")

    // Herb automatically finalizes (cryptographically revokes) Lynne's one-time invitation key.
    await waitForCondition(
      async () => {
        await herbMac.finalizePendingInvitations()
        return herbMac.registry.listPendingInvitations().length === 0
      },
      { backends: [lynnePhone.backend, herbMac.backend], label: "auto-finalize person invitation" },
    )

    // Herb enrolls his second device (mini) via a device link — mini sees BOTH family watchlist
    // AND Herb's split private notes (every split record doc inherited Herb's personal group)!
    const deviceInvite = await herbMac.createDeviceLink()
    const { client: herbMini } = await HsyncClient.join({
      link: deviceInvite.link,
      storage: new MemoryStorageAdapter(),
      syncIntervalMs: 100,
      deviceName: "mini",
      connectDeviceBackend: async (backend, key) => {
        const c = await connectBackendsDirect(
          { backend, verifyingKey: key },
          { backend: herbMac.backend, verifyingKey: herbMac.backend.signer().verifyingKey() },
        )
        cleanups.push(c.disconnect)
        return undefined
      },
      connectInviteBackend: async (inviteBackend, inviteKey) => {
        const c = await connectBackendsDirect(
          { backend: inviteBackend, verifyingKey: inviteKey },
          { backend: herbMac.backend, verifyingKey: herbMac.backend.signer().verifyingKey() },
        )
        return c.disconnect
      },
    })
    cleanups.push(() => herbMini.close())

    const miniNotes = await herbMini.openCollection<NoteRecord>("notes", "docs")
    const splitNote = await miniNotes.get("idea-1")
    expect(splitNote).toEqual({ title: "Private Idea", body: "Only Herb should see this." })

    // Editing a split note on mini syncs back to Mac.
    await miniNotes.patch("idea-1", { body: "Edited on mini" })
    await waitForCondition(async () => (await herbNotes.get("idea-1"))?.body === "Edited on mini", {
      backends: [herbMini.backend, herbMac.backend],
      label: "split record edit sync",
    })
  }, 45_000)

  it("opens a collection from an older version of the app, keeping the newer schema", async () => {
    const { client } = await HsyncClient.bootstrap({ storage: new MemoryStorageAdapter() })
    cleanups.push(() => client.close())
    const definition = { appId: "watchlist", name: "items", audience: "family" as const }
    const newer = await client.defineCollection({
      ...definition,
      description: "Titles, with notes",
      schema: Schema.Struct({
        ...WatchItem.fields,
        notes: Schema.optionalKey(Schema.String),
      }),
    })
    await newer.set("arrival", { title: "Arrival", watchedBy: {}, notes: "Bring tissues" })

    const older = await client.defineCollection<WatchItem>({
      ...definition,
      description: "Titles",
      schema: WatchItem,
    })

    expect(await older.get("arrival")).toMatchObject({ title: "Arrival" })
    const registered = client.getCollectionRegistration("watchlist", "items")
    expect(registered?.description).toBe("Titles, with notes")
    expect(registered?.schema.properties).toHaveProperty("notes")
  })

  it("rejects a schema that neither extends the registered one nor predates it", async () => {
    const { client } = await HsyncClient.bootstrap({ storage: new MemoryStorageAdapter() })
    cleanups.push(() => client.close())
    const definition = { appId: "watchlist", name: "items", audience: "family" as const }
    await client.defineCollection({ ...definition, schema: WatchItem })

    const { title, ...others } = WatchItem.fields
    await expect(
      client.defineCollection({ ...definition, schema: Schema.Struct({ ...others, name: title }) }),
    ).rejects.toThrow(/Breaking schema change/)
  })

  it("gives up joining when it can't reach the sync server", async () => {
    const syncServer = { url: "ws://127.0.0.1:1" }
    const { client } = await HsyncClient.bootstrap({
      storage: new MemoryStorageAdapter(),
      syncServer,
    })
    cleanups.push(() => client.close())
    const { link } = await client.createDeviceLink()

    await expect(
      HsyncClient.join({ link, storage: new MemoryStorageAdapter(), readyTimeoutMs: 300 }),
    ).rejects.toThrow("Couldn't reach the sync server")
  })
})
