import { hasSeveralOrganisations, type Session } from './session'

/**
 * What to say when the signed-in organisation has no repository for this person. It names the organisation (the usual
 * cause is being in another one than expected) and, for someone in several, points to the switcher under the title.
 */
export function noRepositoriesMessage(session: Session): string {
  const where = session.tenantName ? ` in ${session.tenantName}` : ''
  return hasSeveralOrganisations(session)
    ? `You don't have access to any repositories${where}. Tap the organisation name under the title to switch, or ask your EZOFIS administrator.`
    : `You don't have access to any repositories${where}. Ask your EZOFIS administrator.`
}
