import * as Automerge from "@automerge/automerge"
import { describe, expect, it } from "vitest"
import { Collection, createInitialInlineCollectionDoc } from "../index.js"
import type { CollectionConstructorOptions } from "../Collection.js"
import type { InlineCollectionDoc } from "../types.js"

type Title = { title: string; byPerson: Record<string, { watched: boolean; rating?: number }> }

describe("Collection.patch", () => {
  it("keeps a concurrent edit to another part of the same field", async () => {
    const start = createReplica(
      Automerge.from(
        createInitialInlineCollectionDoc<Title>() as unknown as Record<string, unknown>,
      ) as never,
    )
    await start.collection.set("arrival", {
      title: "Arrival",
      byPerson: { herb: { watched: false }, lynne: { watched: false } },
    })
    const herb = createReplica(Automerge.clone(start.doc()))
    const lynne = createReplica(Automerge.clone(start.doc()))

    await lynne.collection.patch("arrival", {
      byPerson: { herb: { watched: false }, lynne: { watched: true, rating: 5 } },
    })
    await herb.collection.patch("arrival", {
      byPerson: { herb: { watched: true }, lynne: { watched: false } },
    })

    const merged = createReplica(Automerge.merge(herb.doc(), lynne.doc()))
    expect((await merged.collection.get("arrival"))?.byPerson).toEqual({
      herb: { watched: true },
      lynne: { watched: true, rating: 5 },
    })
  })

  it("drops nested keys that the new value leaves out", async () => {
    const { collection } = createReplica(
      Automerge.from(
        createInitialInlineCollectionDoc<Title>() as unknown as Record<string, unknown>,
      ) as never,
    )
    await collection.set("arrival", {
      title: "Arrival",
      byPerson: { herb: { watched: true, rating: 4 } },
    })
    await collection.patch("arrival", { byPerson: { herb: { watched: true } } })
    expect((await collection.get("arrival"))?.byPerson).toEqual({ herb: { watched: true } })
  })
})

/** Wrap an Automerge document as one device's copy of a collection. */
function createReplica(
  /** The document to start from. */
  initial: Automerge.Doc<InlineCollectionDoc<Title>>,
) {
  let doc = initial
  const rootHandle = {
    doc: () => doc,
    change: (fn: (draft: InlineCollectionDoc<Title>) => void) => {
      doc = Automerge.change(doc, fn)
    },
  }
  const collection = new Collection<Title>({
    metadata: {
      appId: "watchlist",
      name: "items",
      audience: "family",
      storage: "inline",
      documentUrl: "automerge:test",
      schema: { type: "object" },
    },
    rootHandle,
    audienceGroupBytes: new Uint8Array(32),
  } as unknown as CollectionConstructorOptions<Title>)
  return { collection, doc: () => doc }
}
