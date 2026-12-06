# 001: Personal apps sync through our own Keyhive-based framework

_Decided December 6, 2026._

## Context

Tasks and Watchlist run on DXOS, syncing through DXOS's hosted EDGE service. Getting Tasks reliable took a long series of patches to the DXOS sync stack, and sync has still stopped working for reasons outside our control. DXOS is still looking for product-market fit, and it isn't clear that Herb's use cases fit its long-term plans.

In October we ported x3 and Tasks to Zero, and made a Jazz 2 clone of Tasks for comparison. x3 moved to Zero and went live on November 9. Zero is a good fit for DevResults work, since it's an attractive future path for the DevResults app. But it makes the server the authority: past about a minute offline, the app becomes read-only, and you have to run Postgres, zero-cache and an API.

Herb's personal needs are small: sync across his devices, share some things with Lynne, and let agents read and write everything.

## Decision

DevResults work, including x3, uses Zero. Personal apps use `@herbcaudill/hsync`, a small framework of our own on automerge-repo, Keyhive and Subduction, with a sync server we run ourselves.

- **Server:** a self-hosted Subduction server on a Hetzner VM running NixOS.
- **Access:** Keyhive, used as intended. Each person has a personal group of devices, and enrolling a device once reaches every app. A family group holds Herb's and Lynne's personal groups.
- **Agents:** a generic `hsync` CLI reads and writes any app's data through a registry of schemas stored in the data. Per-app commands are optional.
- **Upstream:** we track Keyhive and Subduction closely and accept their pre-alpha churn.

## Alternatives considered

- **Stay on DXOS.** It works today, but the sync path depends on infrastructure and product decisions outside our control.
- **Zero for everything.** It's server-authoritative and needs more infrastructure than personal apps justify. It also gives up local-first behavior offline.
- **Jazz 2.** It's in alpha and has its own account and sync model. It doesn't improve on control compared with DXOS.
- **A shared secret instead of Keyhive.** It would be simpler, but we chose proper device identity and invitations from the start.

## Consequences

- Keyhive and Subduction are pre-alpha. Upgrades may break things or force a re-sync, and we accept that.
- Data is encrypted end to end, so the server can't recover it. Every enrolled device, including the always-on peers, holds a readable copy.
- Each app on each browser or installed PWA is its own device and enrolls separately.
- Sharing single documents with people outside the family, which Scorable will need, is deferred.
