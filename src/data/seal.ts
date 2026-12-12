import { readSettings } from './settings'

/** What the organisation's round stamp says and how it is drawn. */
export type SealDate = 'assigned' | 'today' | 'typed' | 'none'
export type SealCentre = 'signature' | 'logo' | 'none'

export interface SealConfig {
  /** Written right round the ring. Empty means the company's full name. */
  top: string
  color: string
  centre: SealCentre
  /** Which date sits under the centre: the day the staff was given the item, today, one typed, or none. */
  dateFrom: SealDate
  typedDate: string
}

const KEY = 'ls-invoice.seal'

export function defaultSeal(): SealConfig {
  return { top: '', color: '#1b2a5c', centre: 'signature', dateFrom: 'assigned', typedDate: '' }
}

export function readSeal(): SealConfig {
  const fallback = defaultSeal()
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<SealConfig>
    return { ...fallback, ...parsed }
  } catch {
    return fallback
  }
}

export function writeSeal(next: SealConfig): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage blocked: the stamp simply uses its defaults next time.
  }
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const safeColor = (value: string) => (/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#1b2a5c')
const safeImage = (value: string) => (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : '')

/** The day shown on the stamp for one item, from the person's choice. `assignedOn` is when the staff got the item. */
export function sealDay(config: SealConfig, assignedOn?: string): string {
  const show = (value: string) => {
    const when = new Date(value)
    return Number.isNaN(when.getTime())
      ? ''
      : when.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
  }
  if (config.dateFrom === 'none') return ''
  if (config.dateFrom === 'today') return show(new Date().toISOString())
  if (config.dateFrom === 'typed') return config.typedDate ? show(config.typedDate) : ''
  return assignedOn ? show(assignedOn) : show(new Date().toISOString())
}

export const SEAL_NAME = 'Leather Spa Co Ltd Nigeria'

/** The stamp as one SVG string, with no background, so the screen and the printed page draw exactly the same thing. */
export function sealSvg(config: SealConfig, dateText: string, size = 200): string {
  const settings = readSettings()
  const color = safeColor(config.color)
  const name = escapeXml((config.top.trim() || SEAL_NAME).toUpperCase())
  const picture = safeImage(config.centre === 'logo' ? settings.logoDataUrl : config.centre === 'signature' ? settings.signatureDataUrl : '')
  const ring = `${name} \u2022`
  const weight = (letter: string) => (letter === ' ' ? 0.7 : 'IJ\u2022'.includes(letter) ? 0.6 : 'MW'.includes(letter) ? 1.35 : 1)
  const total = Array.from(ring).reduce((sum, letter) => sum + weight(letter), 0)
  const fontSize = Math.min(17, Math.max(10, Math.round(410 / total / 0.78)))
  // The edge is a ring of upright oval dots, and a finer ring of round dots closes in the middle.
  const edge = Array.from({ length: 84 }, (_, step) =>
    `<ellipse cx="100" cy="6" rx="1.7" ry="3.6" transform="rotate(${((step / 84) * 360).toFixed(2)} 100 100)"/>`,
  ).join('')
  const inner = Array.from({ length: 64 }, (_, step) =>
    `<circle cx="100" cy="43" r="1.15" transform="rotate(${((step / 64) * 360).toFixed(2)} 100 100)"/>`,
  ).join('')
  let used = 0
  const letters = Array.from(ring)
    .map((letter) => {
      const middle = used + weight(letter) / 2
      used += weight(letter)
      const angle = (middle / total) * 360
      return letter === ' '
        ? ''
        : `<text x="100" y="${100 - 68}" transform="rotate(${angle.toFixed(2)} 100 100)" text-anchor="middle">${letter === '\u2022' ? '&#8226;' : letter}</text>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 200 200" style="background:none" role="img" aria-label="${name} stamp">
<g fill="${color}">${edge}${inner}</g>
<g font-family="Georgia, 'Times New Roman', serif" font-weight="bold" font-size="${fontSize}" fill="${color}">${letters}</g>
${picture ? `<image href="${picture}" x="52" y="68" width="96" height="50" preserveAspectRatio="xMidYMid meet"/>` : ''}
${dateText ? `<text x="100" y="${picture ? 134 : 104}" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="${color}" text-anchor="middle">${escapeXml(dateText)}</text>` : ''}
</svg>`
}
