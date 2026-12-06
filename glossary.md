# Glossary

**Device** – one Keyhive identity with its own key: an app in one browser profile, one installed PWA, or one peer on one machine. Each app on each device enrolls separately. Avoid: user, account, client.

**Personal group** – a person's devices, as a Keyhive group. Enrolling a device in it gives that device access to everything the person can reach, across all apps. Avoid: account, identity.

**Family group** – a Keyhive group whose members are Herb's and Lynne's personal groups.

**Audience** – who a collection is for: private (one personal group) or family (the family group).

**Record** – one item an app stores, such as a task or a watchlist title.

**Collection** – a document holding a set of records. The default unit of a document; a large record may be split into its own document.

**Registry** – the well-known document where each app records its schemas and root collections, so peers and agents can find and interpret any app's data.

**Peer** – a long-running `hsync` Node process on one machine, started on demand. It is a device and serves the CLI. Avoid: daemon, agent.

**Device link** – a one-time invitation link that adds a new device to a personal group. The new device replaces the link's key with its own on first use.

**Person invitation** – a one-time link that creates a new person's personal group on their first device and adds it to the family group.
