import type { IdentityConfig } from "../access/types.js"

/** Resolved file paths inside a peer's data directory. */
export interface PeerPaths {
  /** Root data directory (defaults to `~/.hsync` or `HSYNC_DIR`). */
  dataDir: string
  /** Path to `config.json` holding IdentityConfig. */
  configPath: string
  /** Path to `storage.sqlite` holding Subduction + Keyhive state. */
  storagePath: string
  /** Path to `peer.json` holding the active local peer port and bearer token. */
  peerInfoPath: string
}

/** Runtime discovery metadata written to `peer.json` while a peer is running. */
export interface PeerRuntimeInfo {
  /** OS process ID of the running peer. */
  pid: number
  /** Localhost TCP port bound by the peer's HTTP control server. */
  port: number
  /** Random bearer token authenticating local CLI requests. */
  token: string
  /** ISO 8601 timestamp when the peer started. */
  startedAt: string
}

/** Status summary returned by `hsync status` and `hsync peer status`. */
export interface PeerStatus {
  /** Whether the peer process is currently running. */
  running: boolean
  /** Peer PID when running. */
  pid?: number
  /** Local control port when running. */
  port?: number
  /** ISO timestamp when the peer started. */
  startedAt?: string
  /** Data directory path. */
  dataDir: string
  /** Device verifying key ID (base64url) when enrolled. */
  deviceId?: string
  /** Enrolled identity coordinates, if initialized. */
  identity?: IdentityConfig
  /** WebSocket connection status to the configured sync server, if any. */
  syncServerStatus?: string
}

/** JSON-RPC request envelope sent from CLI to PeerServer. */
export interface PeerRpcRequest {
  /** RPC method name. */
  method: string
  /** Method parameters. */
  params?: Record<string, unknown>
}

/** JSON-RPC response envelope returned by PeerServer to CLI. */
export type PeerRpcResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: string; code?: string }
