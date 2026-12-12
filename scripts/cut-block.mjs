/**
 * A tiny, one-off surgery helper: cut a block of lines out of a file by its first and last line
 * markers. Used once while fixing the Settings screen (ITEM 3): the "Authorized signature" card is
 * removed from the page as a whole, and hand-typing a hundred exact lines into an edit is how a stray
 * character gets left behind.
 *
 * Usage: node scripts/cut-block.mjs <file> <startMarker> <endMarker>
 * The markers are matched as plain substrings; both matched lines are included in the cut.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const [file, startMarker, endMarker, extraArg] = process.argv.slice(2)
if (!file || !startMarker || !endMarker) {
  console.error('usage: node scripts/cut-block.mjs <file> <startMarker> <endMarker> [extraLines]')
  process.exit(1)
}

const extra = Number(extraArg ?? 0) || 0

const text = readFileSync(file, 'utf8')
const lines = text.split('\n')
const start = lines.findIndex((line) => line.includes(startMarker))
const end = lines.findIndex((line, index) => index > start && line.includes(endMarker))

if (start === -1 || end === -1 || end <= start) {
  console.error(`markers not found (start=${start}, end=${end})`)
  process.exit(2)
}

console.log(`cutting ${file} lines ${start + 1}..${end + 1} (${end - start + 1} lines)`)
console.log(`first: ${lines[start]}`)
console.log(`last : ${lines[end]}`)
lines.splice(start, end - start + 1 + extra)
writeFileSync(file, lines.join('\n'), 'utf8')
