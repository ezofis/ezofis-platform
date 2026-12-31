import { createFileRoute } from '@tanstack/react-router'
import * as z from 'zod'
import StaffPage from '@/pages/staff/StaffPage'

const staffSearchSchema = z.object({
  edit: z.string().optional(),
  module: z.string().optional(),
  section: z.string().optional(),
})

export const Route = createFileRoute('/_app/staff')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Staff console',
  },
  validateSearch: staffSearchSchema,
})

function RouteComponent() {
  return <StaffPage />
}
