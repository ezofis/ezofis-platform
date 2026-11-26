/**
 * Stripe Checkout in its own tab: the app tab stays on "Complete your payment in the Stripe tab" and waits there.
 * When Stripe sends the payment tab back to EZOFIS (paid or cancelled), that tab tells the app tab over a
 * BroadcastChannel and closes itself. Without a waiting app tab (closed, or the browser blocked the new tab) the
 * pages work as before in the same tab.
 */

const CHANNEL = 'ezofis-stripe-checkout'
const URL_KEY = 'ezofis.checkoutUrl'

export type CheckoutResult = 'cancelled' | 'paid'

type Message =
  | { result: CheckoutResult; sessionId: string; type: 'hello' }
  | { sessionId: string; type: 'host' }

const channel = () =>
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)

/** Opens an empty tab now, inside the click, so the browser allows it. Stripe is loaded into it once the API answers. */
export const openPaymentTab = (loadingText: string): null | Window => {
  try {
    const tab = globalThis.open('', '_blank')
    if (tab) {
      tab.document.title = 'EZOFIS'
      tab.document.body.style.cssText =
        'font-family:Arial,Helvetica,sans-serif;color:#57606a;display:grid;place-items:center;height:100vh;margin:0'
      tab.document.body.textContent = loadingText
    }
    return tab
  } catch {
    return null
  }
}

export const loadPaymentTab = (tab: Window, url: string) => {
  tab.opener = null
  tab.location.href = url
  try {
    sessionStorage.setItem(URL_KEY, url)
  } catch {
    // "Open payment page again" is then not offered
  }
}

/** The Stripe page of the payment this app tab waits for (to open it again). */
export const lastCheckoutUrl = () => {
  try {
    return sessionStorage.getItem(URL_KEY)
  } catch {
    return null
  }
}

/**
 * App tab, while it waits for `sessionId`: answers the payment tab (so it can close) and reports its result.
 * A cancelled payment carries no session id (Stripe's cancel URL has none), so any cancel is taken. Returns cleanup.
 */
export const hostCheckout = (
  sessionId: string,
  onResult: (result: CheckoutResult) => void,
) => {
  const ch = channel()
  if (!ch) return () => {}
  ch.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data
    if (m?.type !== 'hello') return
    if (
      m.sessionId !== sessionId &&
      !(m.result === 'cancelled' && !m.sessionId)
    )
      return
    ch.postMessage({ sessionId: m.sessionId, type: 'host' } satisfies Message)
    onResult(m.result)
  }
  return () => ch.close()
}

/**
 * Payment tab, back from Stripe: tells a waiting app tab the result. Resolves true when an app tab took it over
 * (this tab can then close), false when none answered within a second and a half.
 */
export const reportToAppTab = (
  sessionId: string,
  result: CheckoutResult,
): Promise<boolean> =>
  new Promise((resolve) => {
    const ch = channel()
    if (!ch) {
      resolve(false)
      return
    }
    const timer = setTimeout(() => {
      ch.close()
      resolve(false)
    }, 1500)
    ch.onmessage = (e: MessageEvent<Message>) => {
      if (e.data?.type === 'host' && e.data.sessionId === sessionId) {
        clearTimeout(timer)
        ch.close()
        resolve(true)
      }
    }
    ch.postMessage({ result, sessionId, type: 'hello' } satisfies Message)
  })
