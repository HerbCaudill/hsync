import type { CollectionEntry } from "../collection/types.js"
import type { PeerStatus } from "../peer/types.js"
import type { AppRegistration } from "../registry/types.js"

/** Format `hsync apps` output for humans. */
export function formatApps(
  /** Registered apps list. */
  apps: AppRegistration[],
): string {
  if (apps.length === 0) return "No apps registered yet."
  const lines: string[] = []
  for (const app of apps) {
    const desc = app.description ? ` — ${app.description}` : ""
    lines.push(`${app.id} (${app.name})${desc}`)
    const cols = Object.values(app.collections).sort((a, b) => a.name.localeCompare(b.name))
    for (const col of cols) {
      const colDesc = col.description ? ` — ${col.description}` : ""
      lines.push(`  - ${col.name} [${col.audience}, ${col.storage}]${colDesc}`)
    }
  }
  return lines.join("\n")
}

/** Format `hsync status` / `hsync peer status` output for humans. */
export function formatStatus(
  /** Peer status object. */
  status: PeerStatus,
): string {
  const lines: string[] = [
    `Data dir: ${status.dataDir}`,
    `Peer: ${status.running ? `running (pid ${status.pid}, port ${status.port})` : "stopped"}`,
  ]
  if (status.deviceId) lines.push(`Device ID: ${status.deviceId}`)
  if (status.identity) {
    if (status.identity.personName) lines.push(`Person: ${status.identity.personName}`)
    if (status.identity.deviceName) lines.push(`Device: ${status.identity.deviceName}`)
    lines.push(`Personal group: ${status.identity.personalGroupId}`)
    lines.push(`Family group: ${status.identity.familyGroupId}`)
    lines.push(`Registry: ${status.identity.registryUrl}`)
    if (status.identity.syncServer) {
      const conn = status.syncServerStatus ? ` (${status.syncServerStatus})` : ""
      lines.push(`Sync server: ${status.identity.syncServer.url}${conn}`)
    }
  } else {
    lines.push("Identity: not enrolled (run `hsync init` or `hsync join <link>`)")
  }
  return lines.join("\n")
}

/** Format `hsync list` output for humans. */
export function formatEntries(
  /** Collection entries. */
  entries: CollectionEntry[],
): string {
  if (entries.length === 0) return "No records found."
  return entries.map(entry => `${entry.id}\t${JSON.stringify(entry.data)}`).join("\n")
}
