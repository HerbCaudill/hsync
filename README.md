# `@herbcaudill/hsync`

Local-first end-to-end encrypted sync framework and CLI built on `automerge-repo` v3,
[Keyhive](https://github.com/inkandswitch/keyhive), and
[Subduction](https://github.com/inkandswitch/subduction).

See [plans/001-design.md](./plans/001-design.md), [docs/decisions/001-own-keyhive-framework.md](./docs/decisions/001-own-keyhive-framework.md), and [glossary.md](./glossary.md) for the design and terminology.

## Package entrypoints

- `@herbcaudill/hsync` — isomorphic core (`HsyncClient`, `Collection`, `Registry`, Effect Schema export & validation, Keyhive invitations)
- `@herbcaudill/hsync/browser` — core + `IndexedDBStorageAdapter`
- `@herbcaudill/hsync/node` — core + `SqliteStorageAdapter` (`node:sqlite`), `PeerServer`, `PeerClient`, `runCli`

## Quick start (app)

```ts
import { Schema } from "effect"
import { HsyncClient, IndexedDBStorageAdapter } from "@herbcaudill/hsync/browser"

const WatchItem = Schema.Struct({
  title: Schema.String.pipe(Schema.annotate({ description: "Movie or show title" })),
  year: Schema.optionalKey(Schema.Finite.pipe(Schema.annotate({ description: "Release year" }))),
  watchedBy: Schema.Record(Schema.String, Schema.Boolean).pipe(
    Schema.annotate({ description: "Watched state per person" }),
  ),
})

const storage = new IndexedDBStorageAdapter({ database: "watchlist-hsync" })
const { client, identity } = await HsyncClient.bootstrap({
  storage,
  personName: "Herb",
  syncServer: { url: "wss://sync.herbcaudill.com", verifyingKey: "<server-key>" },
})

const items = await client.defineCollection({
  appId: "watchlist",
  appName: "Watchlist",
  name: "items",
  audience: "family",
  schema: WatchItem,
})

await items.set("arrival", {
  title: "Arrival",
  year: 2016,
  watchedBy: { herb: true, lynne: false },
})
```

## CLI (`hsync`)

`hsync` starts a background local peer on demand (persisting encrypted sync & Keyhive state in
`~/.hsync/storage.sqlite`) and serves both humans and agents:

```bash
# First device
hsync init --server wss://sync.herbcaudill.com --server-key <hex> --person Herb --device Mac

# Enroll another device or invite a family member
hsync invite device
hsync invite person --name Lynne
hsync join "<invitation-link>"

# Inspect apps, schemas, and query or write records
hsync apps
hsync schema watchlist items
hsync sync watchlist items   # waits until this copy has everything the server has
hsync list watchlist items --where watchedBy.lynne=false --json
hsync patch watchlist items arrival '{"watchedBy":{"herb":true,"lynne":true}}'
```

`patch` replaces top-level fields, so a nested value has to be complete: patching `watchedBy` with only Herb's state removes Lynne's.

A peer that has just started answers from its saved copy. Run `hsync sync` first when it matters that the data is current.

## Sync server

The NixOS configuration for the self-hosted Subduction server on Hetzner lives in [`server/`](./server/README.md).

## Development

```bash
pnpm install
pnpm check
pnpm build
```
