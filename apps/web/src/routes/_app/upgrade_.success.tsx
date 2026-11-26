import { createFileRoute } from '@tanstack/react-router'
import * as z from 'zod'
import CheckoutSuccessPage from '@/pages/upgrade/CheckoutSuccessPage'

const searchSchema = z.object({
  /** Stripe Checkout session id ({CHECKOUT_SESSION_ID} in the success URL). */
  session_id: z.string().optional(),
  /** "1": this app tab opened Stripe in a new tab and waits here for the payment. */
  wait: z.string().optional(),
})

export const Route = createFileRoute('/_app/upgrade_/success')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Upgrade',
  },
  validateSearch: searchSchema,
})

function RouteComponent() {
  return <CheckoutSuccessPage />
}
