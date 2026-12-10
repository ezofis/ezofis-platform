/** The payment this tab waits for, kept so a reload goes back to the same wait. */
export const CHECKOUT_WAIT_KEY = 'ezo-checkout-wait'

export const readCheckoutWait = () => {
  try {
    return sessionStorage.getItem(CHECKOUT_WAIT_KEY)
  } catch {
    return null
  }
}
export const saveCheckoutWait = (sessionId: null | string) => {
  try {
    if (sessionId) sessionStorage.setItem(CHECKOUT_WAIT_KEY, sessionId)
    else sessionStorage.removeItem(CHECKOUT_WAIT_KEY)
  } catch {
    // Storage off: a reload shows the plans again; the webhook still activates the plan.
  }
}
