import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { loadPeerInfo, removePeerInfo, resolvePeerPaths } from "./configStore.js"
import type { PeerPaths, PeerRpcResponse, PeerRuntimeInfo, PeerStatus } from "./types.js"

/** Options for creating a `PeerClient` or starting a peer on demand. */
export interface PeerClientOptions {
  /** Optional explicit data directory override. */
  dataDir?: string
  /** Optional override for the command/args used to spawn the background peer process. */
  spawnCommand?: { command: string; args: string[] }
  /** Startup wait timeout in milliseconds (default 15000). */
  startTimeoutMs?: number
}

/** Client for communicating with the local `hsync` peer, starting it on demand if needed. */
export class PeerClient {
  /** Resolved data directory paths. */
  readonly paths: PeerPaths
  readonly #spawnCommand?: { command: string; args: string[] }
  readonly #startTimeoutMs: number

  /** Create a PeerClient targeting `options.dataDir` (defaults to `HSYNC_DIR` or `~/.hsync`). */
  constructor(
    /** Client options. */
    options: PeerClientOptions = {},
  ) {
    this.paths = resolvePeerPaths(options.dataDir)
    this.#spawnCommand = options.spawnCommand
    this.#startTimeoutMs = options.startTimeoutMs ?? 15_000
  }

  /** Check whether a healthy peer is currently serving this data directory. */
  async getRunningPeer(): Promise<PeerRuntimeInfo | undefined> {
    const info = loadPeerInfo(this.paths)
    if (!info) return undefined
    const healthy = await pingPeer(info)
    if (!healthy) {
      removePeerInfo(this.paths)
      return undefined
    }
    return info
  }

  /** Ensure the background peer is running for this data directory, spawning it on demand. */
  async ensureRunning(): Promise<PeerRuntimeInfo> {
    const existing = await this.getRunningPeer()
    if (existing) return existing

    const launch = this.#spawnCommand ?? defaultSpawnCommand(this.paths.dataDir)
    const child = spawn(launch.command, launch.args, {
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, HSYNC_DIR: this.paths.dataDir },
    })
    child.unref()

    const deadline = Date.now() + this.#startTimeoutMs
    while (Date.now() < deadline) {
      const info = loadPeerInfo(this.paths)
      if (info && (await pingPeer(info))) return info
      await sleep(100)
    }

    throw new Error(
      `Timed out waiting for hsync peer in ${this.paths.dataDir} to start after ${this.#startTimeoutMs}ms`,
    )
  }

  /** Send an RPC call to the peer, starting it on demand first. */
  async call<T = unknown>(
    /** RPC method name. */
    method: string,
    /** Method parameters. */
    params?: Record<string, unknown>,
  ): Promise<T> {
    const info = await this.ensureRunning()
    return this.callDirect<T>(info, method, params)
  }

  /** Send an RPC call to a known running peer without auto-starting. */
  async callDirect<T = unknown>(
    /** Running peer metadata. */
    info: PeerRuntimeInfo,
    /** RPC method name. */
    method: string,
    /** Method parameters. */
    params?: Record<string, unknown>,
  ): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${info.port}/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${info.token}`,
      },
      body: JSON.stringify({ method, params }),
    })
    const payload = (await response.json()) as PeerRpcResponse
    if (!payload.ok) {
      throw new Error(payload.error)
    }
    return payload.result as T
  }

  /** Query peer status without starting the peer if it is stopped. */
  async statusWithoutStarting(): Promise<PeerStatus> {
    const info = await this.getRunningPeer()
    if (!info) {
      return {
        running: false,
        dataDir: this.paths.dataDir,
      }
    }
    return this.callDirect<PeerStatus>(info, "status")
  }

  /** Stop the running peer if one is active. Returns true if a peer was stopped. */
  async stop(): Promise<boolean> {
    const info = await this.getRunningPeer()
    if (!info) return false
    await this.callDirect(info, "peer.stop").catch(() => {})
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      if (!(await pingPeer(info))) {
        removePeerInfo(this.paths)
        return true
      }
      await sleep(50)
    }
    removePeerInfo(this.paths)
    return true
  }
}

async function pingPeer(info: PeerRuntimeInfo): Promise<boolean> {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1_000)
    try {
      const res = await fetch(`http://127.0.0.1:${info.port}/health`, {
        headers: { authorization: `Bearer ${info.token}` },
        signal: controller.signal,
      })
      return res.ok
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return false
  }
}

function defaultSpawnCommand(dataDir: string): { command: string; args: string[] } {
  const currentFile = fileURLToPath(import.meta.url)
  const isTsSource = currentFile.endsWith(".ts")
  const binPath = fileURLToPath(
    new URL(isTsSource ? "../cli/bin.ts" : "../cli/bin.js", import.meta.url),
  )
  if (isTsSource) {
    return {
      command: process.execPath,
      args: ["--import", "tsx", binPath, "peer", "start", "--foreground", "--data-dir", dataDir],
    }
  }
  return {
    command: process.execPath,
    args: [binPath, "peer", "start", "--foreground", "--data-dir", dataDir],
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
