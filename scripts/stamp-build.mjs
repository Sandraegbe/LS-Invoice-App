/**
 * ITEM 21 — THE BUILD STAMP.
 *
 * Every build writes the moment it was made into two places:
 *
 *   1. `src/version.ts` — read by the app and shown as small grey text at the very bottom of the left
 *      menu (the same component is the phone's slide-in menu, so both get it).
 *   2. `dist/version.json` — so the live site's version can be read without opening the app.
 *
 * The value is the computer's own local time, written "YYYY-MM-DD HH:MM" — exactly the shape the
 * person compares against the live site. Nothing here is a secret or a deploy credential.
 *
 * This runs as the FIRST step of `npm run build`, so the stamp is the moment the build started, not
 * the moment some later file happened to be read.
 */
import { mkdirSync, writeFileSync } from 'node:fs'

const pad = (n) => String(n).padStart(2, '0')

const now = new Date()
/** "2026-11-29 18:42" — local time, the shape the person reads off the menu. */
const display =
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
  `${pad(now.getHours())}:${pad(now.getMinutes())}`
/** The same moment in full, for comparing two builds built in the same minute. */
const iso = now.toISOString()

writeFileSync(
  'src/version.ts',
  `/**
 * The moment this build was made. Written by scripts/stamp-build.mjs at build time.
 * Shown as small grey text at the bottom of the left menu (and the phone's menu) — ITEM 21.
 * Do not edit by hand: a build overwrites it.
 */
export const BUILD_STAMP = '${display}'
export const BUILD_ISO = '${iso}'
`,
  'utf8',
)

mkdirSync('dist', { recursive: true })
mkdirSync('public', { recursive: true })
const versionFile = `${JSON.stringify({ version: display, iso }, null, 2)}\n`
writeFileSync('dist/version.json', versionFile, 'utf8')
/**
 * The same file in `public/`, which is the copy that really reaches the live site: `vite build`
 * empties `dist/` first, so a `dist/version.json` written before it is swept away. Vite copies
 * everything in `public/` into `dist/` at the end, so this is what makes `dist/version.json` — and
 * therefore `https://ls-invoice-34687.web.app/version.json` — carry the stamp.
 */
writeFileSync('public/version.json', versionFile, 'utf8')

console.log(`build stamp: Version ${display}  (${iso})`)
