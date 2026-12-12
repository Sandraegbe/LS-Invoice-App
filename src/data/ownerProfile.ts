/**
 * THE OWNER'S SHARED SIGNATURE (goes in src\data).
 *
 * Signed once in Settings by the owner or an admin, kept in the database as settings/ownerSign so
 * that every office, on any phone or PC, puts the same signature on the invoices it raises. The
 * old letterhead in settings.ts is not touched.
 */
import { firestoreDb } from '../lib/firebase'

export const OWNER_SIGN_DOC = 'ownerSign'

export interface OwnerProfile {
  signatureDataUrl: string
  signatoryName: string
  signedByEmail: string
}

/** What is saved, or null when nothing is saved or it cannot be read. Never throws. */
export async function readOwnerProfile(orgId: string): Promise<OwnerProfile | null> {
  try {
    const db = await firestoreDb()
    if (!db) return null
    const { doc, getDoc } = await import('firebase/firestore')
    const snap = await getDoc(doc(db, 'settings', OWNER_SIGN_DOC))
    if (!snap.exists()) return null
    const data = snap.data() as Record<string, unknown>
    if (data.orgId !== orgId) return null
    const url = typeof data.signatureDataUrl === 'string' ? data.signatureDataUrl : ''
    if (!url.startsWith('data:image/')) return null
    return {
      signatureDataUrl: url,
      signatoryName: typeof data.signatoryName === 'string' ? data.signatoryName : '',
      signedByEmail: typeof data.signedByEmail === 'string' ? data.signedByEmail : '',
    }
  } catch {
    return null
  }
}

/** Save the signature, or an empty one to take it away. Throws a plain sentence when refused. */
export async function writeOwnerProfile(
  orgId: string,
  input: { signatureDataUrl: string; signatoryName: string; signedByEmail: string },
): Promise<void> {
  const db = await firestoreDb()
  if (!db) throw new Error('Not saved: no connection.')
  const { doc, setDoc } = await import('firebase/firestore')
  try {
    await setDoc(doc(db, 'settings', OWNER_SIGN_DOC), {
      orgId,
      signatureDataUrl: input.signatureDataUrl,
      signatoryName: input.signatoryName,
      signedByEmail: input.signedByEmail,
      updatedAt: new Date().toISOString(),
    })
  } catch (cause) {
    throw new Error(`Not saved: ${cause instanceof Error ? cause.message : 'the database refused it'}`)
  }
}
