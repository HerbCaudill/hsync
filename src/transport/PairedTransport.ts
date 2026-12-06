import {
  createMemorySigner,
  type Transport,
  type TransportAudience,
} from "@automerge/subduction/slim"
import { bytesToHex } from "../access/encoding.js"
import type { KeyhiveBackend } from "../upstream/index.js"

/** A pair of in-process bidirectional Subduction transports. */
export class PairedTransport implements Transport {
  #peer?: PairedTransport
  readonly #inbox: Uint8Array[] = []
  readonly #waiters: { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void }[] = []
  readonly #disconnectCallbacks = new Set<() => void>()
  #closed = false

  /** Create two mutually connected in-process transports. */
  static pair(): [PairedTransport, PairedTransport] {
    const a = new PairedTransport()
    const b = new PairedTransport()
    a.#peer = b
    b.#peer = a
    return [a, b]
  }

  /** Send framed bytes to the paired transport. */
  async sendBytes(
    /** Frame payload bytes. */
    bytes: Uint8Array,
  ): Promise<void> {
    if (this.#closed) throw new Error("PairedTransport is disconnected")
    const copy = new Uint8Array(bytes)
    if (this.#peer) this.#peer.#deliver(copy)
  }

  /** Receive the next framed message from the paired transport. */
  async recvBytes(): Promise<Uint8Array> {
    const next = this.#inbox.shift()
    if (next) return next
    if (this.#closed) throw new Error("PairedTransport is disconnected")
    return new Promise((resolve, reject) => {
      this.#waiters.push({ resolve, reject })
    })
  }

  /** Close both ends of the transport pair. */
  async disconnect(): Promise<void> {
    this.#closeLocal()
    if (this.#peer) this.#peer.#closeLocal()
  }

  /** Register a callback invoked when this transport disconnects. */
  onDisconnect(
    /** Callback invoked on disconnect. */
    callback: () => void,
  ): void {
    if (this.#closed) {
      callback()
      return
    }
    this.#disconnectCallbacks.add(callback)
  }

  #deliver(bytes: Uint8Array): void {
    if (this.#closed) return
    const waiter = this.#waiters.shift()
    if (waiter) waiter.resolve(bytes)
    else this.#inbox.push(bytes)
  }

  #closeLocal(): void {
    if (this.#closed) return
    this.#closed = true
    const error = new Error("PairedTransport disconnected")
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error)
    for (const cb of this.#disconnectCallbacks) cb()
    this.#disconnectCallbacks.clear()
  }
}

/** Connect two KeyhiveBackends directly over an in-process PairedTransport. */
export async function connectBackendsDirect(
  /** Initiating backend and its 32-byte signing key or verifying key. */
  initiator: { backend: KeyhiveBackend; verifyingKey: Uint8Array },
  /** Accepting backend and its 32-byte verifying key. */
  acceptor: { backend: KeyhiveBackend; verifyingKey: Uint8Array },
): Promise<{ disconnect: () => Promise<void> }> {
  const [wireA, wireB] = PairedTransport.pair()
  const audienceForAcceptor: TransportAudience = {
    expectedPeerId: bytesToHex(acceptor.verifyingKey),
  }
  const audienceForInitiator: TransportAudience = {
    expectedPeerId: bytesToHex(initiator.verifyingKey),
  }
  await Promise.all([
    initiator.backend.addConnection(wireA, audienceForAcceptor),
    acceptor.backend.acceptConnection(wireB, audienceForInitiator),
  ])
  return {
    disconnect: () => wireA.disconnect(),
  }
}

/** Derive the 32-byte Ed25519 verifying key from a 32-byte signing key. */
export function verifyingKeyFromSigningKey(
  /** 32-byte Ed25519 secret signing key. */
  signingKey: Uint8Array,
): Uint8Array {
  return createMemorySigner(signingKey).verifyingKey()
}
