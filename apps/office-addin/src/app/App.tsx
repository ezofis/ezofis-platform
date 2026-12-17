import type { Host } from './host'
import { Shell, type ShellConfig } from './screens/Shell'
import { SilentGate } from './screens/SilentGate'

// The add-in, the same for every Office app. What differs per app is only its HostConfig (src/config/<app>.tsx).
// Sign-in is Microsoft only, in every app: the Office account signs in to EZOFIS with no sign-in screen (change request
// A5). There is no email-and-password or other sign-in in the add-ins.

export interface HostConfig extends ShellConfig {
  host: Host
  /** The Office account's address, the sign-in hint (Outlook's mailbox knows it; Word doesn't). */
  officeEmail?: () => string
}

export function App({ config }: { config: HostConfig }) {
  return <SilentGate officeEmail={config.officeEmail ?? (() => '')}>{(session, organisation) => <Shell config={config} session={session} organisation={organisation} />}</SilentGate>
}
