# Plan 001: hsync design

_Agreed with Herb on December 6, 2026. The reasoning is in [decision 001](../docs/decisions/001-own-keyhive-framework.md), and the terms are in the [glossary](../glossary.md)._

## Stack

- `@herbcaudill/hsync` is a public npm package in this repo. The CLI is also named `hsync`.
- It's built on automerge-repo, Keyhive and Subduction. We use the new automerge-repo integration for Keyhive (automerge-repo PR #789), not the deprecated `@automerge/automerge-repo-keyhive` package. We track upstream closely.
- The sync server is a Subduction server on a Hetzner VM running NixOS, configured from this repo, at a stable name such as sync.herbcaudill.com.

## Access

- Each app on each browser profile or installed PWA is a separate device that enrolls on its own. We may later serve all apps from one origin to cut enrollments on desktop.
- A device link works once. An enrolled device creates a fresh key, adds it to the personal group, and puts the private key in the link's fragment. The new device replaces that key with its own on first use. On a machine, `hsync join <link>` does the same.
- The family group holds Herb's and Lynne's personal groups. Each collection's audience is either private or family.
- A person invitation is a one-time link. It creates the new person's personal group on their first device and uses a one-time key to add that group to the family group.
- Sharing single documents with people outside the family is deferred until Scorable needs it.

## Data

- By default, one document holds one collection of records. An app may split a large record into its own document.
- The registry is a well-known document. Each app records its schema there, as Effect Schema exported to JSON Schema with field descriptions, along with its root collections and whether it splits records into their own documents.
- Schema changes are additive only: new fields are optional, and nothing is renamed or removed. For a real break, add a new type and copy the data over once. A device running an older version of an app keeps working against the newer schema, and doesn't overwrite it.

## Agents

- The generic `hsync` CLI lists apps, shows schemas, queries data and writes it. It finds everything through the registry and validates writes against the schema.
- Per-app commands are optional code, such as `hsync tasks …`, for operations where a raw write would break the app's rules. Tasks recurrence is the likely first one. How they load is decided when the first one is needed.
- `hsync` starts a peer on demand on any enrolled machine. The first two are the Mac and the mini.

## Rollout

1. **Watchlist.** The whole watchlist is family, with each person's watched and rated state recorded per person. It's a hard cutover from DXOS with a one-time import.
2. **Tasks.** A hard cutover after Watchlist has proven the stack, with a one-time import from DXOS. We keep the DXOS export as a fallback, and the `tasks` skill moves to `hsync tasks …`.
3. **Shop**, later. Only small UI state syncs, such as checkboxes on shopping lists.

Screentimebank is out of scope. We'll archive tasks-jazz and tasks-zero.
