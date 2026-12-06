import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { IdentityConfig } from "../access/types.js"
import type { PeerPaths, PeerRuntimeInfo } from "./types.js"

/** Resolve the peer data directory and standard file paths inside it. */
export function resolvePeerPaths(
  /** Optional explicit data directory override; falls back to `HSYNC_DIR` or `~/.hsync`. */
  dataDirOverride?: string,
): PeerPaths {
  const raw = dataDirOverride ?? process.env.HSYNC_DIR ?? join(homedir(), ".hsync")
  const dataDir = resolve(raw)
  return {
    dataDir,
    configPath: join(dataDir, "config.json"),
    storagePath: join(dataDir, "storage.sqlite"),
    peerInfoPath: join(dataDir, "peer.json"),
  }
}

/** Load persisted IdentityConfig from `<dataDir>/config.json`, or undefined if not enrolled. */
export function loadIdentityConfig(
  /** Resolved peer paths. */
  paths: PeerPaths,
): IdentityConfig | undefined {
  if (!existsSync(paths.configPath)) return undefined
  const text = readFileSync(paths.configPath, "utf8")
  return JSON.parse(text) as IdentityConfig
}

/** Save IdentityConfig to `<dataDir>/config.json` with restrictive permissions. */
export function saveIdentityConfig(
  /** Resolved peer paths. */
  paths: PeerPaths,
  /** Identity configuration to persist. */
  identity: IdentityConfig,
): void {
  writePrivateJson(paths.dataDir, paths.configPath, identity)
}

/** Load live peer connection metadata from `<dataDir>/peer.json`, or undefined if absent. */
export function loadPeerInfo(
  /** Resolved peer paths. */
  paths: PeerPaths,
): PeerRuntimeInfo | undefined {
  if (!existsSync(paths.peerInfoPath)) return undefined
  try {
    return JSON.parse(readFileSync(paths.peerInfoPath, "utf8")) as PeerRuntimeInfo
  } catch {
    return undefined
  }
}

/** Save live peer connection metadata to `<dataDir>/peer.json` with restrictive permissions. */
export function savePeerInfo(
  /** Resolved peer paths. */
  paths: PeerPaths,
  /** Runtime peer metadata. */
  info: PeerRuntimeInfo,
): void {
  writePrivateJson(paths.dataDir, paths.peerInfoPath, info)
}

/** Delete `<dataDir>/peer.json` if present. */
export function removePeerInfo(
  /** Resolved peer paths. */
  paths: PeerPaths,
): void {
  if (existsSync(paths.peerInfoPath)) {
    rmSync(paths.peerInfoPath, { force: true })
  }
}

function writePrivateJson(dir: string, filePath: string, data: unknown): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  if (process.platform !== "win32") {
    try {
      chmodSync(filePath, 0o600)
    } catch {
      // Ignore if filesystem does not support POSIX permissions.
    }
  }
}
