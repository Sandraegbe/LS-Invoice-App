/**
 * Cut a numbered range of lines out of a file (1-based, inclusive) and print the boundary lines so
 * the person can see exactly what went. Used once, for ITEM 3: the "Authorized signature" card left
 * the Settings screen. Numbers rather than markers because the shell eats arguments containing "<".
 *
 * Usage: node scripts/cut-lines.mjs <file> <firstLine> <lastLine>
 */
import { readFileSync, writeFileSync } from 'node:fs'

const [file, firstArg, lastArg] = process.argv.slice(2)
const first = Number(firstArg)
const last = Number(lastArg)
if (!file || !Number.isFinite(first) || !Number.isFinite(last)) {
  console.error('usage: node scripts/cut-lines.mjs <file> <firstLine> <lastLine>')
  process.exit(1)
}

const lines = readFileSync(file, 'utf8').split('\n')
if (first < 1 || last > lines.length || last < first) {
  console.error(`range ${first}..${last} is outside 1..${lines.length}`)
  process.exit(2)
}

console.log(`file has ${lines.length} lines; cutting ${first}..${last} (${last - first + 1})`)
console.log(`before: ${lines[first - 2] ?? '(start)'}`)
console.log(`first : ${lines[first - 1]}`)
console.log(`last  : ${lines[last - 1]}`)
console.log(`after : ${lines[last] ?? '(end)'}`)
lines.splice(first - 1, last - first + 1)
writeFileSync(file, lines.join('\n'), 'utf8')
