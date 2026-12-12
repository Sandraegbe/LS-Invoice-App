/**
 * PHONE ALERTS FOR THE OWNER AND ADMINS (goes in src\data).
 *
 * A device that turns alerts on is remembered by the Worker. When an office records a payment or
 * presses Treat Unpaid, the app asks the Worker to ring those devices, even when the app is closed.
 * The alert carries no private details: it only says something is waiting. Everything here is
 * best-effort and silent when it fails, because the pop-up and the bell still work.
 */

const WORKER = 'https://lslnvoice.lslnvoice.workers.dev'
const WORKER_FILE = '/push-sw.js'

async function idToken(): Promise<string> {
  try {
    const { getAuth } = await import('firebase/auth')
    return (await getAuth().currentUser?.getIdToken()) ?? ''
  } catch {
    return ''
  }
}

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

export function pushPermission(): 'granted' | 'denied' | 'default' | 'unsupported' {
  return pushSupported() ? Notification.permission : 'unsupported'
}

/** An iPhone only receives alerts once the app is on the Home Screen. */
export function needsHomeScreen(): boolean {
  if (typeof navigator === 'undefined') return false
  const apple = /iPhone|iPad|iPod/i.test(navigator.userAgent)
  const standalone =
    (navigator as unknown as { standalone?: boolean }).standalone === true ||
    (typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches)
  return apple && !standalone
}

function keyBytes(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const raw = atob(padded)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** Subscribe this device and tell the Worker. Returns a plain sentence when it cannot. */
async function subscribeDevice(): Promise<string> {
  const token = await idToken()
  if (!token) return 'Sign in again, then try once more.'
  const registration = await navigator.serviceWorker.register(WORKER_FILE)
  await navigator.serviceWorker.ready
  const keyAnswer = await fetch(`${WORKER}/push/key`)
  if (!keyAnswer.ok) return 'The alert service did not answer yet.'
  const { publicKey } = (await keyAnswer.json()) as { publicKey: string }
  const existing = await registration.pushManager.getSubscription()
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey) as unknown as BufferSource,
    }))
  const saved = await fetch(`${WORKER}/push/subscribe`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  })
  return saved.ok ? '' : 'The alert service would not remember this device.'
}

/** The button's job: ask permission, then subscribe. Needs a real tap. */
export async function enablePhoneAlerts(): Promise<string> {
  if (!pushSupported()) return 'This browser cannot receive alerts.'
  if (needsHomeScreen()) return 'On an iPhone, add the app to the Home Screen first (Share, then Add to Home Screen), then open it from there.'
  try {
    const answer = await Notification.requestPermission()
    if (answer !== 'granted') return 'Alerts were not allowed. They can be allowed in this browser’s site settings.'
    return await subscribeDevice()
  } catch (cause) {
    return cause instanceof Error ? cause.message : 'Alerts could not be turned on.'
  }
}

/** On every start, a device that already allowed alerts quietly renews itself. */
export async function renewPhoneAlerts(): Promise<void> {
  if (pushPermission() !== 'granted') return
  try {
    await subscribeDevice()
  } catch {
    /* silent: the pop-up and the bell still work */
  }
}

/** Ring the owner's and the admins' devices about one paymentChecks record. */
export async function ringOwners(checkId: string): Promise<void> {
  try {
    const token = await idToken()
    if (!token) return
    await fetch(`${WORKER}/push/notify`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ checkId }),
    })
  } catch {
    /* the record is saved; the alert is the part that failed */
  }
}
