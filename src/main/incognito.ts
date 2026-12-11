import { randomUUID } from 'node:crypto'
import { session, type Session, type WebContents } from 'electron'

const privateSessions = new WeakSet<Session>()

/** A partition is unique to the window and is never reused. */
export function createIncognitoSession(): Session {
  const isolated = session.fromPartition(`incognito-${randomUUID()}`, { cache: false })
  privateSessions.add(isolated)
  return isolated
}

/** Use at the source of any browser record or feature that sends page data. */
export function isIncognito(source: Session | WebContents): boolean {
  return privateSessions.has('session' in source ? source.session : source)
}

export async function clearIncognitoSession(isolated: Session): Promise<void> {
  await isolated.clearData()
  await Promise.all([isolated.clearCache(), isolated.clearAuthCache(), isolated.closeAllConnections()])
}
