import { useLingui } from '@lingui/react/macro'
import { useMutation } from '@tanstack/react-query'
import { openBillingPortal } from './api'
import { openPaymentTab } from './checkoutTab'

/**
 * Manage billing opens the Stripe Customer Portal in its own tab. The tab is opened inside the click (so the browser
 * allows it) and Stripe is loaded into it once the API answers; if the browser blocked it, this tab goes.
 */
const useManageBilling = () => {
  const { t } = useLingui()
  const portal = useMutation({
    mutationFn: (_tab: null | Window) => openBillingPortal(),
    onError: (_err, tab) => tab?.close(),
    onSuccess: (url, tab) => {
      if (tab && !tab.closed) {
        tab.opener = null
        tab.location.href = url
      } else globalThis.location.assign(url)
    },
  })
  return {
    opening: portal.isPending,
    manageBilling: () =>
      portal.mutate(openPaymentTab(t`Opening billing in Stripe…`)),
  }
}

export default useManageBilling
