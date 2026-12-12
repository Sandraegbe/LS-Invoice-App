/**
 * Which report the side menu asked for (goes in src\lib).
 *
 * Pressing Executive Overview, Financial Detail, Client Performance or Service levels in the menu
 * writes the choice here and opens Reports; the Reports screen reads it, now and whenever it changes.
 * It is kept in memory only.
 */
let picked = ''
const watchers = new Set<() => void>()

export function pickReport(id: string): void {
  picked = id
  for (const watcher of Array.from(watchers)) watcher()
}

export function pickedReport(): string {
  return picked
}

export function subscribeReportPick(watcher: () => void): () => void {
  watchers.add(watcher)
  return () => {
    watchers.delete(watcher)
  }
}
