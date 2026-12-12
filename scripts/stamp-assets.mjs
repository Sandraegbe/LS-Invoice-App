/**
 * The last step before the files go up (run by firebase.json, "predeploy").
 *
 * The built files are always called assets/app.js and assets/app.css, with no code in the name, so
 * a browser holding an old copy cannot tell that a new build exists. This puts this build's own
 * moment on the end of every file the page loads (`app.js?v=...`): a new build is a new address,
 * and the browser fetches the new file on an ordinary reload, with no Ctrl+Shift+R.
 *
 * It runs after the whole build, so no other build step ever sees the changed addresses. Running it
 * twice does nothing the second time. It never stops a deploy.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const file = 'dist/index.html'
if (!existsSync(file)) {
  console.log('stamp-assets: dist/index.html is not there, nothing stamped')
} else {
  const before = readFileSync(file, 'utf8')
  let moment = String(Date.now())
  try {
    if (existsSync('dist/version.json')) {
      const stamp = JSON.parse(readFileSync('dist/version.json', 'utf8'))
      if (typeof stamp.iso === 'string' && stamp.iso) moment = stamp.iso
    }
  } catch {
    // The clock above is used instead.
  }
  const tag = encodeURIComponent(moment)
  const after = before.replace(/(src|href)="(\.?\/?assets\/[^"?#]+)"/g, `$1="$2?v=${tag}"`)
  writeFileSync(file, after)
  console.log(`stamp-assets: ${(after.match(/assets\/[^"]+\?v=/g) ?? []).length} files stamped`)
  for (const line of after.split('\n')) {
    if (line.includes('<script') || line.includes('stylesheet')) console.log(`  ${line.trim()}`)
  }
}
