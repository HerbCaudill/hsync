# Vendored upstream automerge-repo v3 Keyhive & Subduction backends

These two directories (`subduction/` and `keyhive/`) are vendored verbatim from
[`automerge/automerge-repo` PR #789](https://github.com/automerge/automerge-repo/pull/789)
at commit `d1a900cc137f85f6d75cf24c5f4662cf1dd32ed9` (MIT License, Copyright Automerge contributors).

## Why vendored

At the time of creation, `automerge-repo` PR #789 ("Add Keyhive access control and E2EE") is open
against `repo-v3` and `@automerge/automerge-repo-keyhive@3.x` is marked `private: true` (not yet
published to npm). The matching `@automerge/automerge-repo-subduction` changes (`keyhive` option,
`onKeyhiveOutcome`, `syncDocument`) are also only on PR #789.

The heavy WASM dependencies (`@automerge/automerge`, `@automerge/automerge-repo@3.0.0-beta.0`,
`@automerge/subduction@0.28.0`, `@keyhive/keyhive@0.8.3`) are installed normally from npm.

## Replacing with upstream npm packages

Once PR #789 merges and `@automerge/automerge-repo-keyhive@3.x` and
`@automerge/automerge-repo-subduction@3.x` are published to npm:

1. Add both packages to `package.json`.
2. Update the re-exports in `src/upstream/index.ts` to point to the npm packages.
3. Delete `src/upstream/subduction/` and `src/upstream/keyhive/`.
