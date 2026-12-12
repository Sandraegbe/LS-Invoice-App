/**
 * A REAL RUN of the "keep me signed in" storage rule, with a fake browser around it.
 *
 * Why this exists: reading the code cannot show that a reload finds the token again. This script
 * puts two disk-backed stand-ins where the browser's localStorage and sessionStorage go, loads the
 * real src/lib/noBrowserStorage.ts (bundled by esbuild), has it write Firebase's own key through the
 * app's storage, and then — in a SEPARATE process, which is what a reload really is — loads it again
 * and asks whether the token is still there.
 *
 * Run it as:  node scripts/keep-signed-in-test.mjs first && node scripts/keep-signed-in-test.mjs
 *             second && node scripts/keep-signed-in-test.mjs clean
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const box = join(here, '..', '.keep-test')
const shimPath = join(box, 'shim.mjs')
const localFile = join(box, 'local.json')
const sessionFile = join(box, 'session.json')

const TOKEN_KEY = 'firebase:authUser:fake-api-key:[DEFAULT]'
const TOKEN_VALUE = '{"uid":"u1","email":"owner@example.com"}'

/** A Storage that writes to a JSON file, so a second process can read what the first left. */
class DiskStorage {
  constructor(file) {
    this.file = file
  }

  read() {
    if (!existsSync(this.file)) return {}
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      return {}
    }
  }

  write(data) {
    writeFileSync(this.file, JSON.stringify(data))
  }

  get length() {
    return Object.keys(this.read()).length
  }

  key(index) {
    return Object.keys(this.read())[index] ?? null
  }

  getItem(key) {
    const data = this.read()
    const name = String(key)
    return Object.prototype.hasOwnProperty.call(data, name) ? data[name] : null
  }

  setItem(key, value) {
    const data = this.read()
    data[String(key)] = String(value)
    this.write(data)
  }

  removeItem(key) {
    const data = this.read()
    delete data[String(key)]
    this.write(data)
  }

  clear() {
    this.write({})
  }
}

const phase = process.argv[2] ?? 'first'
let failed = 0

function check(what, ok, detail) {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === undefined ? '' : `  →  ${detail}`}`)
}

if (phase === 'clean') {
  rmSync(box, { recursive: true, force: true })
  console.log('PASS  removed the test folder', box)
  process.exit(0)
}

const realLocal = new DiskStorage(localFile)
const realSession = new DiskStorage(sessionFile)

if (phase === 'first') {
  mkdirSync(box, { recursive: true })
  /* What an older build left on this device: invoice lists, clients, drafts, a queue. All of it
     must be off the disk once the app starts, and none of it may come back. */
  realLocal.setItem('lsinvoice.invoices', '[{"number":"LS-2026-0001"}]')
  realLocal.setItem('lsinvoice.clients', '[{"name":"Ada"}]')
  realLocal.setItem('lsinvoice.drafts', '{"a":1}')
  realLocal.setItem('ls.lastvisit', '/app/invoices')
  realSession.setItem('lsinvoice.queue', 'waiting bytes')
}

/* The fake browser, in place before the module loads, exactly as main.tsx imports it. */
globalThis.window = globalThis.window ?? {}
globalThis.window.localStorage = realLocal
globalThis.window.sessionStorage = realSession

await import(pathToFileURL(shimPath).href)

const storage = globalThis.window.localStorage
const session = globalThis.window.sessionStorage

if (phase === 'first') {
  /* Firebase Authentication writing its token through whatever `window.localStorage` now is. */
  storage.setItem(TOKEN_KEY, TOKEN_VALUE)
  /* And the app writing its own things right afterwards — none of which may reach the disk. */
  storage.setItem('ls.lastvisit', '/app/invoices')
  storage.setItem('lsinvoice.invoices', '[{"number":"LS-2026-0002"}]')
  session.setItem('ls.draft', 'half-typed invoice')

  const onDisk = new DiskStorage(localFile)
  const sessionOnDisk = new DiskStorage(sessionFile)

  check('Firebase token readable through the app storage', storage.getItem(TOKEN_KEY) === TOKEN_VALUE)
  check('Firebase token is on the disk, where a reload can find it', onDisk.getItem(TOKEN_KEY) === TOKEN_VALUE, onDisk.getItem(TOKEN_KEY))
  check(
    'the token is the ONLY key on the disk',
    onDisk.length === 1 && onDisk.key(0) === TOKEN_KEY,
    `${onDisk.length} key(s): ${[0, 1, 2, 3].map((i) => onDisk.key(i)).filter(Boolean).join(', ')}`,
  )
  check('the old build\'s invoice list was wiped off the disk', onDisk.getItem('lsinvoice.invoices') === null)
  check('the old build\'s client list was wiped off the disk', onDisk.getItem('lsinvoice.clients') === null)
  check('the old build\'s drafts were wiped off the disk', onDisk.getItem('lsinvoice.drafts') === null)
  check('a key the app writes now never reaches the disk', onDisk.getItem('ls.lastvisit') === null)
  check('session storage holds none of the app\'s own keys', sessionOnDisk.length === 0, `${sessionOnDisk.length} key(s)`)
  check('what a screen reads back from memory still works', storage.getItem('ls.lastvisit') === '/app/invoices')
} else {
  /* A fresh page load: nothing has been written this time, only read. */
  check('after a reload the token is still there', storage.getItem(TOKEN_KEY) === TOKEN_VALUE, storage.getItem(TOKEN_KEY))
  check('after a reload none of the app\'s own keys are there', storage.getItem('ls.lastvisit') === null)
  check('after a reload the app storage counts the token', storage.length === 1, `${storage.length} key(s)`)
  check('after a reload session storage is empty', session.length === 0, `${session.length} key(s)`)
}

console.log(failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`)
process.exit(failed === 0 ? 0 : 1)
